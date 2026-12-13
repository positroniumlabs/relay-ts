<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  ChatlogAnchorMode,
  MediaChatlogResponse,
  MediaFile,
  MediaStorageSummary,
} from '@/src/api/types';
import ModalDialog from '@/src/components/ModalDialog.vue';
import PlaybackTransport from '@/src/components/cockpit/PlaybackTransport.vue';
import { confirmAction } from '@/src/composables/useConfirm';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { formatBytes, formatDateTime, formatUptime } from '@/src/utils/format';

defineProps<{ embedded?: boolean }>();

const { applyQueue, refreshPlayback, refreshStatus } = useStore();
const { pushToast } = useToast();
const enqueueBusy = ref<string | null>(null);

const files = ref<MediaFile[]>([]);
const storage = ref<MediaStorageSummary | null>(null);
const loading = ref(false);
const uploading = ref(false);
const progress = ref(0);
const uploadSpeedBps = ref(0);
const dragging = ref(false);
const deleting = ref<string | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const failedThumbs = reactive<Record<string, boolean>>({});

const chatlogModalFile = ref<MediaFile | null>(null);
const chatlogDetail = ref<MediaChatlogResponse | null>(null);
const chatlogLoading = ref(false);
const chatlogBusy = ref(false);
const chatlogFileInput = ref<HTMLInputElement | null>(null);
const chatlogEnabled = ref(true);
const chatlogAnchorMode = ref<ChatlogAnchorMode>('first_message');
const chatlogAnchorTime = ref('');
const chatlogOffsetSeconds = ref(0);

const chatlogModalTitle = computed(() =>
  chatlogModalFile.value ? `Replay-Chatlog · ${chatlogModalFile.value.filename}` : 'Replay-Chatlog',
);

function syncChatlogForm(detail: MediaChatlogResponse | null): void {
  const b = detail?.binding;
  if (!b) {
    chatlogEnabled.value = true;
    chatlogAnchorMode.value = 'first_message';
    chatlogAnchorTime.value = '';
    chatlogOffsetSeconds.value = 0;
    return;
  }
  chatlogEnabled.value = b.enabled;
  chatlogAnchorMode.value = b.anchor_mode;
  chatlogAnchorTime.value = b.anchor_time || b.first_message_at;
  chatlogOffsetSeconds.value = b.time_offset_seconds;
}

async function openChatlogModal(file: MediaFile): Promise<void> {
  chatlogModalFile.value = file;
  chatlogDetail.value = null;
  chatlogLoading.value = true;
  try {
    const res = await api.media.getChatlog(file.filename);
    chatlogDetail.value = res;
    syncChatlogForm(res);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    chatlogLoading.value = false;
  }
}

function closeChatlogModal(): void {
  if (chatlogBusy.value) return;
  chatlogModalFile.value = null;
  chatlogDetail.value = null;
}

function pickChatlogFile(): void {
  chatlogFileInput.value?.click();
}

async function onChatlogFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const picked = input.files?.[0];
  input.value = '';
  const target = chatlogModalFile.value;
  if (!picked || !target) return;

  chatlogBusy.value = true;
  try {
    const res = await api.media.importChatlog(target.filename, picked, {
      enabled: chatlogEnabled.value,
      anchor_mode: chatlogAnchorMode.value,
      ...(chatlogAnchorMode.value === 'custom' && chatlogAnchorTime.value.trim()
        ? { anchor_time: chatlogAnchorTime.value.trim() }
        : {}),
      time_offset_seconds: chatlogOffsetSeconds.value,
    });
    chatlogDetail.value = res;
    syncChatlogForm(res);
    pushToast(
      `Chatlog importiert: ${res.binding.message_count} Nachrichten${res.binding.session_id != null ? ` (Session #${res.binding.session_id})` : ''}.`,
      'success',
    );
    await Promise.allSettled([load(), refreshStatus()]);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    chatlogBusy.value = false;
  }
}

async function saveChatlogSettings(): Promise<void> {
  const target = chatlogModalFile.value;
  if (!target || !chatlogDetail.value?.binding) return;
  chatlogBusy.value = true;
  try {
    const res = await api.media.updateChatlog(target.filename, {
      enabled: chatlogEnabled.value,
      anchor_mode: chatlogAnchorMode.value,
      ...(chatlogAnchorMode.value === 'custom'
        ? { anchor_time: chatlogAnchorTime.value.trim() }
        : {}),
      time_offset_seconds: Number(chatlogOffsetSeconds.value) || 0,
    });
    chatlogDetail.value = res;
    syncChatlogForm(res);
    pushToast('Chatlog-Einstellungen gespeichert.', 'success');
    await Promise.allSettled([load(), refreshStatus()]);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    chatlogBusy.value = false;
  }
}

async function deleteChatlogBinding(): Promise<void> {
  const target = chatlogModalFile.value;
  if (!target) return;
  chatlogBusy.value = true;
  try {
    await api.media.deleteChatlog(target.filename);
    chatlogDetail.value = { binding: null, sample_messages: [] };
    syncChatlogForm(null);
    pushToast(`Chatlog für „${target.filename}“ entfernt.`, 'success');
    await Promise.allSettled([load(), refreshStatus()]);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    chatlogBusy.value = false;
  }
}

function nudgeChatlogOffset(deltaSeconds: number): void {
  if (deltaSeconds === 0) {
    chatlogOffsetSeconds.value = 0;
  } else {
    chatlogOffsetSeconds.value = Math.round((Number(chatlogOffsetSeconds.value) || 0) + deltaSeconds);
  }
}

const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024 * 1024;
const maxUploadLabel = computed(() => {
  const bytes = storage.value?.max_upload_bytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const gb = bytes / (1024 * 1024 * 1024);
  return Number.isInteger(gb) ? `${gb} GB` : formatBytes(bytes);
});

const hasFiles = computed(() => files.value.length > 0);
const totalBytes = computed(
  () => storage.value?.total_bytes ?? files.value.reduce((sum, file) => sum + file.size, 0),
);

const ACCEPT = '.mp4,.webm,.mov,.mkv,.m4v,video/mp4,video/webm,video/quicktime,video/x-matroska,video/x-m4v';

function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return '–';
  return formatUptime(seconds);
}

function formatResolution(file: MediaFile): string {
  if (file.width && file.height) return `${file.width}×${file.height}`;
  if (file.height) return `${file.height}p`;
  return '–';
}

function codecLabel(file: MediaFile): string {
  if (file.is_h264 === true) return 'H.264';
  if (file.codec) return file.codec.toUpperCase();
  if (file.is_h264 === false) return 'Nicht H.264';
  return '–';
}

function thumbSrc(file: MediaFile): string {
  const base = file.thumbnail_url ?? api.media.thumbnailUrl(file.filename);
  return `${base}?v=${encodeURIComponent(file.modified_at)}`;
}

function markThumbFailed(filename: string): void {
  failedThumbs[filename] = true;
}

async function load(): Promise<void> {
  loading.value = true;
  try {
    const response = await api.media.list();
    files.value = response.files;
    storage.value = response.storage ?? null;
    for (const key of Object.keys(failedThumbs)) delete failedThumbs[key];
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    loading.value = false;
  }
}

function openPicker(): void {
  fileInput.value?.click();
}

function onFileSelect(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) void upload(file);
}

function onDrop(event: DragEvent): void {
  dragging.value = false;
  const file = event.dataTransfer?.files?.[0];
  if (file) void upload(file);
}

async function upload(file: File): Promise<void> {
  if (uploading.value) return;
  uploading.value = true;
  progress.value = 0;
  uploadSpeedBps.value = 0;
  try {
    const result = await api.media.upload(file, (percent, speedBps) => {
      progress.value = percent;
      if (speedBps !== undefined && Number.isFinite(speedBps)) {
        uploadSpeedBps.value = speedBps;
      }
    });
    const meta = result.file;
    const detail = meta.is_h264
      ? `${meta.height ? `${meta.height}p, ` : ''}H.264`
      : 'Codec wird beim Abspielen neu kodiert';
    pushToast(`„${meta.filename}“ hochgeladen (${formatBytes(meta.size)}) · ${detail}`, 'success');
    await load();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    uploading.value = false;
    progress.value = 0;
    uploadSpeedBps.value = 0;
  }
}

async function remove(file: MediaFile): Promise<void> {
  if (
    !(await confirmAction(
      `Video „${file.filename}“ löschen?\n\nWird auch von Playlists verwendet.`,
      { title: 'Video löschen', confirmLabel: 'Löschen' },
    ))
  ) {
    return;
  }
  deleting.value = file.filename;
  try {
    await api.media.remove(file.filename);
    pushToast(`„${file.filename}“ gelöscht.`, 'success');
    await load();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    deleting.value = null;
  }
}

async function enqueueVideo(file: MediaFile, mode: 'now' | 'next' | 'end'): Promise<void> {
  enqueueBusy.value = `${mode}:${file.filename}`;
  try {
    const res = await api.playback.enqueue(`file:${file.filename}`, mode);
    applyQueue(res.queue);
    await Promise.allSettled([refreshPlayback(), refreshStatus()]);
    pushToast(
      mode === 'now'
        ? `„${file.filename}“ wird jetzt abgespielt.`
        : mode === 'next'
          ? `„${file.filename}“ kommt als Nächstes in der Queue.`
          : `„${file.filename}“ zur Regie-Queue hinzugefügt.`,
      'success',
    );
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    enqueueBusy.value = null;
  }
}

onMounted(load);
</script>

<template>
  <div :class="embedded ? 'stack' : 'page'">
    <div v-if="!embedded" class="page-head">
      <div>
        <h1>Medien</h1>
      </div>
      <div class="page-actions">
        <button type="button" class="btn btn-ghost" :disabled="loading" @click="load">
          Aktualisieren
        </button>
      </div>
    </div>

    <PlaybackTransport />

    <section class="card" aria-labelledby="media-upload-title">
      <div class="card-head">
        <div>
          <h2 id="media-upload-title" class="card-title">Video hochladen</h2>
          <p class="card-sub">Max. {{ maxUploadLabel }} · .mp4 .webm .mov .mkv .m4v</p>
        </div>
        <span v-if="uploading" class="badge tone-info">Lädt hoch…</span>
      </div>

      <div
        class="media-dropzone"
        :class="{ 'is-dragging': dragging, 'is-busy': uploading }"
        role="button"
        tabindex="0"
        :aria-disabled="uploading"
        @click="openPicker"
        @keydown.enter.prevent="openPicker"
        @keydown.space.prevent="openPicker"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="onDrop"
      >
        <input
          ref="fileInput"
          class="sr-only"
          type="file"
          :accept="ACCEPT"
          :disabled="uploading"
          @change="onFileSelect"
        />
        <p v-if="!uploading">
          Video hierher ziehen oder <span class="link">klicken zum Auswählen</span>.
        </p>
        <p v-else>
          „{{ progress }} %“ hochgeladen…<template v-if="uploadSpeedBps > 0"> ({{ formatBytes(uploadSpeedBps) }}/s)</template>
        </p>
        <div v-if="uploading" class="progress-track" aria-hidden="true">
          <div class="progress-fill" :style="{ width: `${progress}%` }"></div>
        </div>
      </div>
    </section>

    <section class="card" aria-labelledby="media-list-title">
      <div class="card-head">
        <div>
          <h2 id="media-list-title" class="card-title">Vorhandene Videos</h2>
          <p class="card-sub">
            {{ files.length }} Dateien · {{ formatBytes(totalBytes) }} in <code>data/media/</code>
            <template v-if="storage?.filesystem">
              · {{ formatBytes(storage.filesystem.available_bytes) }} frei
            </template>
          </p>
        </div>
        <span v-if="loading" class="badge tone-neutral">Lädt…</span>
      </div>

      <div v-if="!hasFiles && !loading" class="empty">
        <p>Noch keine Videos hochgeladen.</p>
      </div>

      <div v-else class="table-wrap">
        <table class="data-table" role="table">
          <caption class="sr-only">Lokale Playlist-Videos</caption>
          <thead>
            <tr role="row">
              <th scope="col" role="columnheader">Datei</th>
              <th scope="col" role="columnheader">Dauer</th>
              <th scope="col" role="columnheader">Auflösung</th>
              <th scope="col" role="columnheader">Codec</th>
              <th scope="col" role="columnheader">Chatlog</th>
              <th scope="col" role="columnheader">Größe</th>
              <th scope="col" role="columnheader">Geändert</th>
              <th scope="col" role="columnheader">Aktionen</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="file in files" :key="file.filename" role="row">
              <td data-label="Datei" role="cell">
                <div class="media-file-cell">
                  <div class="media-thumb-box" aria-hidden="true">
                    <img
                      v-if="!failedThumbs[file.filename]"
                      :src="thumbSrc(file)"
                      alt=""
                      class="media-thumb"
                      loading="lazy"
                      decoding="async"
                      width="80"
                      height="45"
                      @error="markThumbFailed(file.filename)"
                    />
                    <span v-else class="media-thumb-fallback mono">MP4</span>
                  </div>
                  <span class="mono">{{ file.filename }}</span>
                </div>
              </td>
              <td data-label="Dauer" role="cell" class="mono">{{ formatDuration(file.duration) }}</td>
              <td data-label="Auflösung" role="cell" class="mono">{{ formatResolution(file) }}</td>
              <td data-label="Codec" role="cell">
                <span
                  v-if="file.is_h264 === true"
                  class="badge tone-success badge-xs"
                >
                  H.264
                </span>
                <span
                  v-else-if="file.is_h264 === false"
                  class="badge tone-warning badge-xs"
                  title="Wird beim Abspielen neu kodiert"
                >
                  {{ codecLabel(file) }}
                </span>
                <span v-else class="muted">–</span>
              </td>
              <td data-label="Chatlog" role="cell">
                <div class="chatlog-cell">
                  <button
                    v-if="file.chatlog"
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :title="`Session ${file.chatlog.session_id ?? '–'} · ${file.chatlog.message_count} Nachrichten`"
                    @click="openChatlogModal(file)"
                  >
                    <span
                      class="badge badge-xs"
                      :class="file.chatlog.enabled ? 'tone-success' : 'tone-neutral'"
                    >
                      {{ file.chatlog.enabled ? 'Aktiv' : 'Aus' }}
                    </span>
                    <span class="mono">{{ file.chatlog.message_count }} Nachr.</span>
                    <span v-if="file.chatlog.time_offset_seconds !== 0" class="mono muted">
                      ({{ file.chatlog.time_offset_seconds > 0 ? '+' : '' }}{{ file.chatlog.time_offset_seconds }}s)
                    </span>
                  </button>
                  <button
                    v-else
                    type="button"
                    class="btn btn-ghost btn-xs"
                    @click="openChatlogModal(file)"
                  >
                    + Chatlog
                  </button>
                </div>
              </td>
              <td data-label="Größe" role="cell" class="mono">{{ formatBytes(file.size) }}</td>
              <td data-label="Geändert" role="cell">{{ formatDateTime(file.modified_at) }}</td>
              <td data-label="Aktionen" role="cell">
                <div class="row-actions">
                  <button
                    type="button"
                    class="btn btn-primary btn-xs"
                    :disabled="enqueueBusy !== null || deleting !== null || uploading"
                    title="Video sofort über die Regie-Queue abspielen"
                    @click="enqueueVideo(file, 'now')"
                  >
                    <span v-if="enqueueBusy === `now:${file.filename}`" class="spinner" aria-hidden="true"></span>
                    ▶ Sofort
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :disabled="enqueueBusy !== null || deleting !== null || uploading"
                    title="Als Nächstes in die Queue einreihen"
                    @click="enqueueVideo(file, 'next')"
                  >
                    + Nächstes
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :disabled="enqueueBusy !== null || deleting !== null || uploading"
                    title="Ans Ende der Queue hängen"
                    @click="enqueueVideo(file, 'end')"
                  >
                    + Queue
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :disabled="enqueueBusy !== null || deleting !== null || uploading"
                    @click="remove(file)"
                  >
                    <span v-if="deleting === file.filename" class="spinner" aria-hidden="true"></span>
                    Löschen
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
    <ModalDialog
      :open="chatlogModalFile !== null"
      :title="chatlogModalTitle"
      size="lg"
      @close="closeChatlogModal"
    >
      <div class="chatlog-modal-body">
        <div class="chatlog-import-bar">
          <input
            ref="chatlogFileInput"
            class="sr-only"
            type="file"
            accept=".json,.jsonl,.ndjson,application/json"
            :disabled="chatlogBusy"
            @change="onChatlogFileSelected"
          />
          <div>
            <strong>TokTracker Chatlog-Export (.json / .jsonl)</strong>
            <p class="card-sub">
              Wird lokal unter <code>data/chatlogs/</code> gespeichert — keine Live-API-Last beim Abspielen.
            </p>
          </div>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="chatlogBusy || chatlogLoading"
            @click="pickChatlogFile"
          >
            {{ chatlogDetail?.binding ? 'Neuen Chatlog ersetzen…' : 'JSON-Export hochladen…' }}
          </button>
        </div>

        <div v-if="chatlogLoading" class="empty">Lade Chatlog-Details…</div>

        <template v-else-if="chatlogDetail?.binding">
          <div class="chatlog-meta-grid">
            <div class="chatlog-meta-item">
              <span class="muted">Streamer</span>
              <strong class="mono">{{ chatlogDetail.binding.streamer_username ? `@${chatlogDetail.binding.streamer_username}` : '–' }}</strong>
            </div>
            <div class="chatlog-meta-item">
              <span class="muted">Session</span>
              <strong class="mono">{{ chatlogDetail.binding.session_id != null ? `#${chatlogDetail.binding.session_id}` : '–' }}</strong>
            </div>
            <div class="chatlog-meta-item">
              <span class="muted">Nachrichten</span>
              <strong class="mono">{{ chatlogDetail.binding.message_count }}</strong>
            </div>
            <div class="chatlog-meta-item">
              <span class="muted">Chatlog-Dauer</span>
              <strong class="mono">{{ formatDuration(chatlogDetail.binding.duration_seconds) }}</strong>
            </div>
            <div class="chatlog-meta-item chatlog-meta-wide">
              <span class="muted">Zeitspanne</span>
              <span class="mono">{{ chatlogDetail.binding.first_message_at }} → {{ chatlogDetail.binding.last_message_at }}</span>
            </div>
          </div>

          <div class="chatlog-settings-grid">
            <label class="chatlog-check">
              <input v-model="chatlogEnabled" type="checkbox" :disabled="chatlogBusy" />
              <span>Chatlog beim Video-Replay automatisch einspielen</span>
            </label>

            <div class="field-row">
              <label class="field-label" for="chatlog-anchor-mode">Zeit-Anker</label>
              <select id="chatlog-anchor-mode" v-model="chatlogAnchorMode" class="input" :disabled="chatlogBusy">
                <option value="first_message">Erste Chat-Nachricht = Video 00:00</option>
                <option value="custom">Eigene Stream-Startzeit (ISO)</option>
              </select>
            </div>

            <div v-if="chatlogAnchorMode === 'custom'" class="field-row">
              <label class="field-label" for="chatlog-anchor-time">Anker-Startzeit</label>
              <input
                id="chatlog-anchor-time"
                v-model="chatlogAnchorTime"
                type="text"
                class="input mono"
                placeholder="2026-12-12T19:47:00"
                :disabled="chatlogBusy"
              />
            </div>

            <div class="field-row">
              <label class="field-label" for="chatlog-offset">
                Zeit-Offset (Sekunden · + = Chat später, − = Chat früher)
              </label>
              <div class="chatlog-offset-row">
                <input
                  id="chatlog-offset"
                  v-model.number="chatlogOffsetSeconds"
                  type="number"
                  step="1"
                  class="input mono chatlog-offset-input"
                  :disabled="chatlogBusy"
                />
                <button type="button" class="btn btn-ghost btn-xs mono" :disabled="chatlogBusy" @click="nudgeChatlogOffset(-5)">−5s</button>
                <button type="button" class="btn btn-ghost btn-xs mono" :disabled="chatlogBusy" @click="nudgeChatlogOffset(-1)">−1s</button>
                <button type="button" class="btn btn-ghost btn-xs mono" :disabled="chatlogBusy" @click="nudgeChatlogOffset(0)">0</button>
                <button type="button" class="btn btn-ghost btn-xs mono" :disabled="chatlogBusy" @click="nudgeChatlogOffset(1)">+1s</button>
                <button type="button" class="btn btn-ghost btn-xs mono" :disabled="chatlogBusy" @click="nudgeChatlogOffset(5)">+5s</button>
              </div>
            </div>
          </div>

          <div v-if="chatlogDetail.sample_messages.length > 0" class="chatlog-samples">
            <div class="chatlog-samples-head muted">Erste Nachrichten (Vorschau)</div>
            <div
              v-for="msg in chatlogDetail.sample_messages"
              :key="msg.id"
              class="chatlog-sample-row"
            >
              <span class="mono muted chatlog-sample-t">+{{ msg.t_seconds }}s</span>
              <span class="mono chatlog-sample-user">@{{ msg.username }}</span>
              <span class="chatlog-sample-text">{{ msg.text }}</span>
            </div>
          </div>

          <div class="chatlog-modal-actions">
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="chatlogBusy"
              @click="deleteChatlogBinding"
            >
              Verknüpfung entfernen
            </button>
            <div class="chatlog-modal-actions-right">
              <button type="button" class="btn btn-ghost btn-sm" :disabled="chatlogBusy" @click="closeChatlogModal">
                Schließen
              </button>
              <button type="button" class="btn btn-primary btn-sm" :disabled="chatlogBusy" @click="saveChatlogSettings">
                Speichern
              </button>
            </div>
          </div>
        </template>

        <div v-else class="empty">
          <p>Diesem Video ist noch kein TokTracker-Chatlog zugeordnet.</p>
        </div>
      </div>
    </ModalDialog>
  </div>
</template>

<style scoped>
.chatlog-cell {
  display: flex;
  align-items: center;
  gap: 6px;
}
.chatlog-modal-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.chatlog-import-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  background: var(--surface-2);
}
.chatlog-meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
  gap: 8px;
}
.chatlog-meta-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  background: var(--surface-2);
  font-size: 12px;
}
.chatlog-meta-wide {
  grid-column: 1 / -1;
}
.chatlog-settings-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.chatlog-check {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  cursor: pointer;
}
.chatlog-offset-row {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.chatlog-offset-input {
  width: 110px;
}
.chatlog-samples {
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  background: var(--surface-2);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
}
.chatlog-samples-head {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  margin-bottom: 2px;
}
.chatlog-sample-row {
  display: grid;
  grid-template-columns: 56px auto 1fr;
  gap: 8px;
  align-items: baseline;
}
.chatlog-sample-t {
  font-size: 11px;
}
.chatlog-sample-user {
  font-weight: 600;
  color: var(--accent-text);
}
.chatlog-modal-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 4px;
}
.chatlog-modal-actions-right {
  display: flex;
  gap: 8px;
}
</style>
