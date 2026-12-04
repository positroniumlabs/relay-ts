<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  MediaFile,
  QueueEntryKind,
  QueueSnapshot,
  QueueViewEntry,
  Streamer,
} from '@/src/api/types';
import AppSkeleton from '@/src/components/ui/AppSkeleton.vue';
import { confirmAction } from '@/src/composables/useConfirm';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';

const { store, applyQueue, refreshPlayback, refreshStatus } = useStore();
const { pushToast } = useToast();

const media = ref<MediaFile[]>([]);
const selectedMedia = ref('');
const selectedStreamer = ref('');
const selectedScreen = ref<'pause' | 'startup'>('pause');
const history = ref<{ channel: string; label: string; played_at: string }[]>([]);
const selectedPlaylist = ref('');
const playlistMode = ref<'replace' | 'append'>('replace');
const busy = ref(false);
const editingDurationId = ref<string | null>(null);
const editingDurationValue = ref('');
const draggingId = ref<string | null>(null);
const dragOverIndex = ref<number | null>(null);
const listEl = ref<HTMLElement | null>(null);
const listWindow = ref<HTMLElement | null>(null);
const listScrollable = ref(false);

const queue = computed(() => store.queue);
const entries = computed(() => queue.value?.entries ?? []);
const activeIndex = computed(() => queue.value?.index ?? null);
const loopMode = computed<'off' | 'all' | 'one'>(
  () => queue.value?.loop_mode ?? (queue.value?.loop ? 'all' : 'off'),
);
const loopLabel = computed(() => {
  switch (loopMode.value) {
    case 'all':
      return '🔁 Loop alle';
    case 'one':
      return '🔂 Loop eins';
    default:
      return '🔁 Loop aus';
  }
});

function cycleLoop(): void {
  const next = loopMode.value === 'off' ? 'all' : loopMode.value === 'all' ? 'one' : 'off';
  const msg =
    next === 'all'
      ? 'Loop über alle Einträge.'
      : next === 'one'
        ? 'Aktueller Eintrag wird wiederholt.'
        : 'Loop deaktiviert.';
  void run(async () => {
    const res = await api.playback.loop(next);
    pushToast(msg, 'success');
    return res;
  });
}
const enabledStreamers = computed(() => store.streamers.filter((streamer) => streamer.enabled));

/** Streamer state for a queue entry (#94). */
function entryStreamer(entry: QueueViewEntry): Streamer | undefined {
  if (entry.kind !== 'streamer') return undefined;
  return store.streamers.find(
    (candidate) => candidate.id === entry.channel || candidate.tiktok === entry.channel,
  );
}

function entryStatus(entry: QueueViewEntry): { label: string; tone: string } | null {
  if (entry.kind !== 'streamer') return null;
  const streamer = entryStreamer(entry);
  if (!streamer) return { label: 'unbekannt', tone: 'tone-muted' };
  if (!streamer.enabled) return { label: 'deaktiviert', tone: 'tone-warning' };
  if (!streamer.youtube_key_set && streamer.youtube_key_source === 'none') {
    return { label: 'kein Key', tone: 'tone-danger' };
  }
  return null;
}

const mediaDurations = computed(() => {
  const map = new Map<string, number>();
  for (const file of media.value) {
    if (file.duration && file.duration > 0) map.set(`file:${file.filename}`, file.duration);
  }
  return map;
});

function formatClock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
    : `${minutes}:${String(secs).padStart(2, '0')}`;
}

function entryDuration(entry: QueueViewEntry): { seconds: number | null; overridden: boolean } {
  if (entry.duration_seconds != null && entry.duration_seconds > 0) {
    return { seconds: entry.duration_seconds, overridden: true };
  }
  const probed = mediaDurations.value.get(entry.channel) ?? null;
  return { seconds: probed, overridden: false };
}

function startDurationEdit(entry: QueueViewEntry): void {
  editingDurationId.value = entry.id;
  const info = entryDuration(entry);
  editingDurationValue.value = info.seconds ? String(Math.round(info.seconds)) : '';
}

function cancelDurationEdit(): void {
  editingDurationId.value = null;
  editingDurationValue.value = '';
}

async function saveDurationEdit(id: string): Promise<void> {
  const raw = editingDurationValue.value.trim();
  const value = raw === '' ? null : Math.max(1, Math.round(Number(raw)));
  if (raw !== '' && !Number.isFinite(Number(raw))) {
    pushToast('Bitte eine gültige Dauer in Sekunden eingeben.', 'error');
    return;
  }
  editingDurationId.value = null;
  await run(() => api.queue.updateEntry(id, value));
}

const KIND_LABELS: Record<QueueEntryKind, string> = {
  file: 'Video',
  streamer: 'Stream',
  screen: 'Screen',
};

function kindLabel(kind: QueueEntryKind): string {
  return KIND_LABELS[kind] ?? kind;
}

async function loadHistory(): Promise<void> {
  try {
    history.value = (await api.playback.history()).history;
  } catch {
    history.value = [];
  }
}

async function loadMedia(): Promise<void> {
  try {
    media.value = (await api.media.list()).files;
  } catch {
    media.value = [];
  }
}

async function run(action: () => Promise<{ queue?: QueueSnapshot }>): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    const res = await action();
    if (res.queue) applyQueue(res.queue);
    await Promise.allSettled([refreshPlayback(), refreshStatus()]);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busy.value = false;
  }
}

function enqueueEntry(channel: string, mode: 'now' | 'next' | 'end', toast?: string): void {
  void (async () => {
    if (busy.value) return;
    busy.value = true;
    try {
      const res = await api.playback.enqueue(channel, mode);
      applyQueue(res.queue);
      await Promise.allSettled([refreshPlayback(), refreshStatus()]);
      if (toast) pushToast(toast, 'success');
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    } finally {
      busy.value = false;
    }
  })();
}

function addMedia(mode: 'now' | 'next' | 'end' = 'end'): void {
  if (selectedMedia.value) enqueueEntry(`file:${selectedMedia.value}`, mode);
}

function addStreamer(mode: 'now' | 'next' | 'end' = 'end'): void {
  if (selectedStreamer.value) enqueueEntry(selectedStreamer.value, mode);
}

function addScreen(mode: 'now' | 'end' = 'end'): void {
  enqueueEntry(`screen:${selectedScreen.value}`, mode);
}

function remove(id: string): void {
  void run(() => api.queue.remove(id));
}

function duplicate(id: string): void {
  void run(() => api.queue.duplicate(id));
}

/** Copies or plays an entry from history in the queue (#94). */
function enqueueHistory(channel: string, mode: 'now' | 'end' = 'end'): void {
  enqueueEntry(
    channel,
    mode,
    mode === 'now' ? 'Wird jetzt abgespielt.' : 'Wieder ans Ende der Queue gehängt.',
  );
}

function loadPlaylist(playNow = false): void {
  const id = selectedPlaylist.value;
  if (!id) return;
  const effectiveMode = playNow ? 'replace' : playlistMode.value;
  void (async () => {
    if (busy.value) return;
    busy.value = true;
    try {
      const res = await api.playback.queueFromPlaylist(id, effectiveMode, playNow);
      applyQueue(res.queue);
      await Promise.allSettled([refreshPlayback(), refreshStatus()]);
      pushToast(
        playNow
          ? 'Playlist in die Queue geladen und gestartet.'
          : effectiveMode === 'replace'
            ? 'Playlist in die Queue geladen.'
            : 'Playlist an die Queue angehängt.',
        'success',
      );
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    } finally {
      busy.value = false;
    }
  })();
}

function move(id: string, direction: number): void {
  const index = entries.value.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  void run(() => api.queue.move(id, index + direction));
}

function onDragStart(id: string, event: DragEvent): void {
  draggingId.value = id;
  event.dataTransfer?.setData('text/plain', id);
}

function onDragOver(index: number): void {
  dragOverIndex.value = index;
}

function onDrop(targetIndex: number): void {
  const id = draggingId.value;
  draggingId.value = null;
  dragOverIndex.value = null;
  if (!id) return;
  const from = entries.value.findIndex((entry) => entry.id === id);
  if (from < 0 || from === targetIndex) return;
  void run(() => api.queue.move(id, targetIndex));
}

function onDragEnd(): void {
  draggingId.value = null;
  dragOverIndex.value = null;
}

function onPointerDragStart(id: string, event: PointerEvent): void {
  if (event.pointerType === 'mouse' || busy.value) return;
  const target = event.currentTarget as HTMLElement | null;
  target?.setPointerCapture?.(event.pointerId);
  draggingId.value = id;
  const from = entries.value.findIndex((entry) => entry.id === id);
  dragOverIndex.value = from;
}

function onPointerDragMove(event: PointerEvent): void {
  if (!draggingId.value || !listEl.value) return;
  const items = Array.from(listEl.value.querySelectorAll<HTMLElement>('.regie-item'));
  for (let i = 0; i < items.length; i += 1) {
    const rect = items[i]!.getBoundingClientRect();
    if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
      dragOverIndex.value = i;
      break;
    }
  }
}

function onPointerDragEnd(): void {
  if (!draggingId.value) return;
  const id = draggingId.value;
  const targetIndex = dragOverIndex.value;
  draggingId.value = null;
  dragOverIndex.value = null;
  if (targetIndex === null) return;
  const from = entries.value.findIndex((entry) => entry.id === id);
  if (from >= 0 && from !== targetIndex) {
    void run(() => api.queue.move(id, targetIndex));
  }
}

function play(index: number): void {
  void run(() => api.queue.play(index));
}

/* ------------------------------------------------------------ touch swipe (#88) */

const swipe = ref<{ id: string; startX: number; startY: number; dx: number } | null>(null);
/** Horizontal distance in px that counts as a swipe instead of a tap. */
const SWIPE_THRESHOLD = 72;

function onSwipeStart(entry: QueueViewEntry & { id: string }, event: PointerEvent): void {
  if (event.pointerType === 'mouse') return;
  swipe.value = { id: entry.id, startX: event.clientX, startY: event.clientY, dx: 0 };
}

function onSwipeMove(event: PointerEvent): void {
  const state = swipe.value;
  if (!state) return;
  const dx = event.clientX - state.startX;
  const dy = event.clientY - state.startY;
  // Vertical movement means the operator is scrolling the list, not swiping.
  if (Math.abs(dy) > 24 && Math.abs(dy) > Math.abs(dx)) {
    swipe.value = null;
    return;
  }
  state.dx = dx;
}

function swipeOffset(id: string): string {
  const state = swipe.value;
  if (!state || state.id !== id || Math.abs(state.dx) < 8) return 'none';
  const clamped = Math.max(-120, Math.min(120, state.dx));
  return `translateX(${clamped}px)`;
}

function onSwipeEnd(entry: QueueViewEntry & { id: string }, index: number): void {
  const state = swipe.value;
  swipe.value = null;
  if (!state || state.id !== entry.id) return;
  if (state.dx <= -SWIPE_THRESHOLD) {
    remove(entry.id);
    return;
  }
  if (state.dx >= SWIPE_THRESHOLD) {
    play(index);
  }
}

async function clear(): Promise<void> {
  if (
    !(await confirmAction('Regie-Queue leeren?', {
      title: 'Regie-Queue leeren',
      confirmLabel: 'Leeren',
    }))
  ) {
    return;
  }
  await run(() => api.queue.clear());
}

/** Fades the list edge while more entries are below (#94). */
function updateListScrollable(): void {
  const element = listWindow.value;
  if (!element) return;
  listScrollable.value = element.scrollHeight - element.scrollTop - element.clientHeight > 4;
}

let resizeObserver: ResizeObserver | null = null;

onMounted(() => {
  void loadMedia();
  void loadHistory();
  if (typeof ResizeObserver !== 'undefined' && listWindow.value) {
    resizeObserver = new ResizeObserver(updateListScrollable);
    resizeObserver.observe(listWindow.value);
    if (listEl.value) resizeObserver.observe(listEl.value);
  }
  void nextTick(updateListScrollable);
});

onBeforeUnmount(() => resizeObserver?.disconnect());

// Refresh the history whenever the queue snapshot changes.
watch(
  () => queue.value?.index,
  () => void loadHistory(),
);

watch(
  () => entries.value.length,
  () => void nextTick(updateListScrollable),
);
</script>

<template>
  <section class="card regie-queue" aria-labelledby="regie-title">
    <div class="card-head regie-head">
      <div>
        <h2 id="regie-title" class="card-title">Regie-Queue</h2>
        <p class="card-sub regie-head-sub">
          {{ entries.length }} {{ entries.length === 1 ? 'Eintrag' : 'Einträge' }}
          <template v-if="activeIndex !== null"> · #{{ activeIndex + 1 }} läuft</template>
        </p>
      </div>
      <div class="card-badges">
        <button
          type="button"
          class="btn btn-xs"
          :class="loopMode !== 'off' ? 'btn-primary' : 'btn-ghost'"
          :disabled="busy"
          title="Loop-Modus wechseln (Aus → Alle → Eins)"
          @click="cycleLoop"
        >
          {{ loopLabel }}
        </button>
        <span v-if="queue?.playing" class="badge tone-success">Läuft</span>
        <span v-else class="badge tone-muted">Gestoppt</span>
        <span v-if="entries.length > 0" class="badge tone-neutral mono">
          {{ activeIndex != null ? activeIndex + 1 : '–' }}/{{ entries.length }}
        </span>
      </div>
    </div>

    <details class="regie-details regie-add-details">
      <summary>
        <span class="regie-details-chevron" aria-hidden="true"></span>
        Eintrag hinzufügen
      </summary>
      <div class="regie-add">
        <div class="regie-add-group">
          <span class="regie-add-label">Video</span>
          <div class="regie-add-row">
            <select v-model="selectedMedia" aria-label="Video auswählen">
              <option value="" disabled>Video wählen …</option>
              <option v-for="file in media" :key="file.filename" :value="file.filename">
                {{ file.filename }}{{ file.duration ? ` (${formatClock(file.duration)})` : '' }}
              </option>
            </select>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="busy || !selectedMedia"
              title="Video sofort in der Queue abspielen"
              @click="addMedia('now')"
            >
              ▶ Sofort
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy || !selectedMedia"
              title="Direkt nach dem aktuellen Eintrag einreihen"
              @click="addMedia('next')"
            >
              + Nächstes
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy || !selectedMedia"
              title="Ans Ende der Queue hängen"
              @click="addMedia('end')"
            >
              + Ende
            </button>
          </div>
        </div>
        <div class="regie-add-group">
          <span class="regie-add-label">Streamer</span>
          <div class="regie-add-row">
            <select v-model="selectedStreamer" aria-label="Streamer auswählen">
              <option value="" disabled>Streamer wählen …</option>
              <option v-for="streamer in enabledStreamers" :key="streamer.id" :value="streamer.id">
                {{ streamer.name }}
              </option>
            </select>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="busy || !selectedStreamer"
              title="Streamer sofort über die Queue starten"
              @click="addStreamer('now')"
            >
              ▶ Sofort
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy || !selectedStreamer"
              title="Direkt nach dem aktuellen Eintrag einreihen"
              @click="addStreamer('next')"
            >
              + Nächstes
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy || !selectedStreamer"
              title="Ans Ende der Queue hängen"
              @click="addStreamer('end')"
            >
              + Ende
            </button>
          </div>
        </div>
        <div class="regie-add-group">
          <span class="regie-add-label">Playlist</span>
          <div class="regie-add-row">
            <select v-model="selectedPlaylist" aria-label="Playlist auswählen">
              <option value="" disabled>Playlist laden …</option>
              <option v-for="playlist in store.playlists" :key="playlist.id" :value="playlist.id">
                {{ playlist.name }} ({{ playlist.channels.length }})
              </option>
            </select>
            <select v-model="playlistMode" aria-label="Playlist-Modus" class="regie-mode-select">
              <option value="replace">ersetzen</option>
              <option value="append">anhängen</option>
            </select>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="busy || !selectedPlaylist"
              title="Playlist in die Queue laden und sofort starten"
              @click="loadPlaylist(true)"
            >
              ▶ Starten
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy || !selectedPlaylist"
              title="Playlist als Kopie in die Regie-Queue laden"
              @click="loadPlaylist(false)"
            >
              + Laden
            </button>
          </div>
        </div>
        <div class="regie-add-group">
          <span class="regie-add-label">Screen</span>
          <div class="regie-add-row">
            <select v-model="selectedScreen" aria-label="Screen auswählen">
              <option value="pause">Pausenscreen</option>
              <option value="startup">Startbildschirm</option>
            </select>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="busy"
              @click="addScreen('now')"
            >
              ▶ Sofort
            </button>
            <button type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="addScreen('end')">
              + Ende
            </button>
          </div>
        </div>
      </div>
    </details>

    <div
      ref="listWindow"
      class="regie-list-window"
      :class="{ 'is-scrollable': listScrollable }"
      @scroll.passive="updateListScrollable"
    >
      <div v-if="!queue" class="regie-skeleton">
        <AppSkeleton :lines="3" height="40px" radius="8px" width="100%" />
        <span class="sr-only">Regie-Queue wird geladen</span>
      </div>
      <ol v-else-if="entries.length > 0" ref="listEl" class="regie-list">
        <li
          v-for="(entry, index) in entries"
          :key="entry.id"
          class="regie-item"
          :class="{
            'is-active': activeIndex === index,
            'is-drag-over': dragOverIndex === index && draggingId !== entry.id,
            'is-swiping': swipe?.id === entry.id && Math.abs(swipe.dx) > 8,
          }"
          :style="{ transform: swipeOffset(entry.id) }"
          @pointerdown="onSwipeStart(entry, $event)"
          @pointermove="onSwipeMove"
          @pointerup="onSwipeEnd(entry, index)"
          @pointercancel="swipe = null"
          draggable="true"
          @dragstart="onDragStart(entry.id, $event)"
          @dragover.prevent="onDragOver(index)"
          @drop.prevent="onDrop(index)"
          @dragend="onDragEnd"
        >
          <span
            class="drag-handle mono"
            title="Ziehen zum Verschieben"
            @pointerdown="onPointerDragStart(entry.id, $event)"
            @pointermove="onPointerDragMove"
            @pointerup="onPointerDragEnd"
            @pointercancel="onPointerDragEnd"
          >
            ⋮⋮
          </span>
          <span class="regie-index mono">{{ index + 1 }}</span>
          <span class="regie-kind" :class="`is-${entry.kind}`">{{ kindLabel(entry.kind) }}</span>
          <span
            v-if="entryStatus(entry)"
            class="badge badge-xs"
            :class="entryStatus(entry)?.tone"
            :title="'Wird beim Abspielen automatisch aktiviert'"
          >
            {{ entryStatus(entry)?.label }}
          </span>
          <span class="regie-label" :title="entry.channel">
            {{ entry.label }}
            <template v-if="editingDurationId === entry.id">
              <span class="regie-duration-edit">
                <input
                  v-model="editingDurationValue"
                  type="number"
                  min="1"
                  max="86400"
                  class="regie-duration-input"
                  placeholder="Sek."
                  aria-label="Dauer in Sekunden"
                  @keydown.enter.prevent="saveDurationEdit(entry.id)"
                  @keydown.escape.prevent="cancelDurationEdit"
                />
                <button
                  type="button"
                  class="btn btn-ghost btn-xs"
                  @click="saveDurationEdit(entry.id)"
                >
                  OK
                </button>
                <button type="button" class="btn btn-ghost btn-xs" @click="cancelDurationEdit">
                  ✕
                </button>
              </span>
            </template>
            <button
              v-else-if="entry.kind === 'file' || entryDuration(entry).seconds !== null"
              type="button"
              class="regie-duration-pill mono"
              :class="{ 'is-overridden': entryDuration(entry).overridden }"
              title="Dauer anpassen (leer = automatisch)"
              @click="startDurationEdit(entry)"
            >
              {{
                entryDuration(entry).seconds !== null
                  ? formatClock(entryDuration(entry).seconds!)
                  : 'Dauer'
              }}
            </button>
          </span>
          <span class="regie-item-actions">
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy || index === 0"
              aria-label="Nach oben"
              @click="move(entry.id, -1)"
            >
              ↑
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy || index === entries.length - 1"
              aria-label="Nach unten"
              @click="move(entry.id, 1)"
            >
              ↓
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy"
              aria-label="Eintrag duplizieren"
              title="Duplizieren"
              @click="duplicate(entry.id)"
            >
              ⧉
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy"
              aria-label="Ab dieser Stelle abspielen"
              @click="play(index)"
            >
              ▶
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="busy"
              aria-label="Eintrag entfernen"
              @click="remove(entry.id)"
            >
              ✕
            </button>
          </span>
        </li>
      </ol>
      <div v-else class="empty compact regie-empty">
        <p>Noch keine Einträge.</p>
      </div>
    </div>

    <details v-if="history.length > 0" class="regie-details regie-history">
      <summary>
        <span class="regie-details-chevron" aria-hidden="true"></span>
        Zuletzt gespielt ({{ history.length }})
      </summary>
      <ul>
        <li v-for="item in history.slice(0, 8)" :key="`${item.channel}-${item.played_at}`">
          <span class="regie-history-label" :title="item.channel">{{ item.label }}</span>
          <span class="mono">{{ new Date(item.played_at).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) }}</span>
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            :disabled="busy"
            title="Sofort abspielen"
            @click="enqueueHistory(item.channel, 'now')"
          >
            ▶
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            :disabled="busy"
            title="Erneut ans Ende der Queue hängen"
            @click="enqueueHistory(item.channel, 'end')"
          >
            +
          </button>
        </li>
      </ul>
    </details>

    <div class="regie-footer">
      <button
        type="button"
        class="btn btn-ghost"
        :disabled="busy || entries.length === 0"
        @click="clear"
      >
        Leeren
      </button>
      <RouterLink to="/media" class="btn btn-ghost btn-sm">Videos verwalten</RouterLink>
    </div>
  </section>
</template>
