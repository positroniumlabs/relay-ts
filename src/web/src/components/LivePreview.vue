<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { api } from '@/src/api/client';
import type { StreamState, YouTubeBroadcast } from '@/src/api/types';

type PlayerStatus = 'idle' | 'connecting' | 'playing' | 'error' | 'unsupported';
type PreviewMode = 'program' | 'relay' | 'youtube';

const PREVIEW_MODE_STORAGE_KEY = 'relay.preview.mode';

function loadSavedMode(): PreviewMode {
  try {
    const saved = window.localStorage.getItem(PREVIEW_MODE_STORAGE_KEY);
    if (saved === 'program' || saved === 'relay' || saved === 'youtube') return saved;
  } catch {
    /* ignore storage errors */
  }
  return 'program';
}

const props = defineProps<{ state: StreamState | null; sinkRunning?: boolean; embedded?: boolean }>();

const video = ref<HTMLVideoElement | null>(null);
type Mpegts = typeof import('mpegts.js').default;
type Player = ReturnType<Mpegts['createPlayer']>;

let mpegts: Mpegts | null = null;
const player = shallowRef<Player | null>(null);
const status = ref<PlayerStatus>('idle');
const mode = ref<PreviewMode>(loadSavedMode());
const muted = ref(true);
const error = ref('');
const broadcasts = ref<YouTubeBroadcast[]>([]);
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let autoRetries = 0;
const MAX_AUTO_RETRIES = 5;

function clearRetryTimer(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

const liveBroadcast = computed<YouTubeBroadcast | null>(
  () =>
    broadcasts.value.find((broadcast) => broadcast.status === 'live') ??
    broadcasts.value.find((broadcast) => broadcast.stream_status === 'active') ??
    null,
);

const chatUrl = computed(() => {
  const broadcast = liveBroadcast.value;
  return broadcast
    ? `https://www.youtube.com/live_chat?v=${encodeURIComponent(broadcast.id)}`
    : '';
});

const embedUrl = computed(() => {
  const broadcast = liveBroadcast.value;
  return broadcast
    ? `https://www.youtube.com/embed/${encodeURIComponent(broadcast.id)}?autoplay=1&mute=1`
    : '';
});

const effectiveStreamSource = computed<'program' | 'relay'>(() =>
  mode.value === 'program' && props.sinkRunning ? 'program' : 'relay',
);

const streamUrl = computed(() =>
  effectiveStreamSource.value === 'program'
    ? '/api/preview.ts?source=program'
    : '/api/preview.ts?source=relay',
);

const isProgramFallback = computed(
  () => mode.value === 'program' && !props.sinkRunning && canPlay.value,
);

async function loadChat(): Promise<void> {
  try {
    const youtube = await api.youtube.status();
    broadcasts.value = youtube.connected ? (await api.youtube.broadcasts()).items : [];
  } catch {
    broadcasts.value = [];
  }
}

const canPlay = computed(() =>
  ['live', 'paused', 'starting'].includes(props.state ?? ''),
);
const isRunning = computed(() => status.value === 'connecting' || status.value === 'playing');

function destroyPlayer(): void {
  const current = player.value;
  player.value = null;
  if (!current) return;
  try {
    current.pause();
    current.unload();
    current.detachMediaElement();
    current.destroy();
  } catch {
    /* already destroyed */
  }
}

async function loadMpegts(): Promise<Mpegts> {
  if (!mpegts) {
    const module = await import('mpegts.js');
    mpegts = module.default;
  }
  return mpegts;
}

async function start(): Promise<void> {
  clearRetryTimer();
  if (mode.value === 'youtube' || !canPlay.value || !video.value || isRunning.value) return;
  const lib = await loadMpegts();
  if (!lib.isSupported()) {
    status.value = 'unsupported';
    error.value = 'Dein Browser unterstützt keine MSE-Wiedergabe.';
    return;
  }
  destroyPlayer();
  error.value = '';
  status.value = 'connecting';
  const instance = lib.createPlayer(
    { type: 'mse', isLive: true, url: streamUrl.value },
    {
      enableWorker: false,
      lazyLoad: true,
      liveBufferLatencyChasing: true,
      liveBufferLatencyMaxLatency: 4,
      liveBufferLatencyMinRemain: 0.5,
    },
  );
  player.value = instance;
  instance.on(lib.Events.ERROR, (_type, detail) => {
    if (player.value !== instance) return;
    status.value = 'error';
    error.value = `Vorschau nicht verfügbar (${detail}).`;
    if (canPlay.value && autoRetries < MAX_AUTO_RETRIES) {
      autoRetries += 1;
      clearRetryTimer();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (canPlay.value) void start();
      }, 1500);
    }
  });
  instance.on(lib.Events.MEDIA_INFO, () => {
    if (player.value !== instance) return;
    autoRetries = 0;
    status.value = 'playing';
  });
  instance.attachMediaElement(video.value);
  instance.load();
  const playback = instance.play();
  if (playback && typeof playback.then === 'function') {
    void playback.catch(() => {
      status.value = 'error';
      error.value = 'Wiedergabe wurde vom Browser blockiert. Bitte erneut starten.';
    });
  }
}

function stop(): void {
  clearRetryTimer();
  autoRetries = 0;
  destroyPlayer();
  status.value = 'idle';
  error.value = '';
}

function reload(): void {
  stop();
  void start();
}

function toggleMute(): void {
  muted.value = !muted.value;
  if (video.value) video.value.muted = muted.value;
}

async function fullscreen(): Promise<void> {
  if (video.value?.requestFullscreen) await video.value.requestFullscreen();
}

function setMode(next: PreviewMode): void {
  if (mode.value === next) return;
  const wasRunning = isRunning.value;
  mode.value = next;
  try {
    window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, next);
  } catch {
    /* ignore storage errors */
  }
  if (next === 'youtube') {
    stop();
    if (broadcasts.value.length === 0) void loadChat();
    return;
  }
  if (wasRunning && canPlay.value) {
    stop();
    void start();
  }
}

watch(
  effectiveStreamSource,
  (next, prev) => {
    if (next !== prev && mode.value !== 'youtube' && isRunning.value && canPlay.value) {
      stop();
      void start();
    }
  },
);

watch(
  () => props.state,
  (next) => {
    if (!['live', 'paused', 'starting'].includes(next ?? '') && player.value) {
      stop();
    }
  },
);

let previewObserver: IntersectionObserver | null = null;
let autoPausedByScroll = false;

watch(
  canPlay,
  (ok) => {
    if (ok && broadcasts.value.length === 0) void loadChat();
  },
  { immediate: true },
);

onMounted(() => {
  if ('IntersectionObserver' in window && video.value) {
    previewObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        if (!entry.isIntersecting && player.value && status.value === 'playing') {
          // Out of viewport: pause to save CPU, battery, and buffer churn
          try {
            player.value.pause();
            autoPausedByScroll = true;
          } catch {
            /* ignore */
          }
        } else if (entry.isIntersecting && autoPausedByScroll && player.value) {
          // Back in viewport: resume playback
          autoPausedByScroll = false;
          void player.value.play()?.catch(() => {
            /* ignore */
          });
        }
      },
      { threshold: 0.1 },
    );
    previewObserver.observe(video.value);
  }
});

onBeforeUnmount(() => {
  if (previewObserver) {
    previewObserver.disconnect();
    previewObserver = null;
  }
  stop();
});
</script>

<template>
  <section
    :class="embedded ? 'live-preview-embedded' : 'card live-preview-card'"
    aria-labelledby="live-preview-title"
  >
    <h2 v-if="embedded" id="live-preview-title" class="sr-only">Live-Vorschau</h2>
    <div v-else class="card-head">
      <div>
        <h2 id="live-preview-title" class="card-title">Live-Vorschau</h2>
        <p class="card-sub">Unabhängig vom YouTube-Sink.</p>
      </div>
      <div class="card-badges">
        <span
          class="badge"
          :class="status === 'playing' ? 'tone-success' : status === 'error' ? 'tone-danger' : 'tone-neutral'"
        >
          {{ status === 'playing' ? 'Live' : status === 'connecting' ? 'Verbinde…' : status === 'error' ? 'Fehler' : 'Bereit' }}
        </span>
        <a
          v-if="chatUrl"
          :href="chatUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="btn btn-ghost btn-sm"
          aria-label="YouTube-Live-Chat öffnen"
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" aria-hidden="true">
            <path
              d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5c-1.5 0-2.9-.4-4.1-1L3 20l1-5.2a8.4 8.4 0 0 1-1-4.3A8.5 8.5 0 0 1 11.5 2 8.5 8.5 0 0 1 21 11.5Z"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linejoin="round"
            />
          </svg>
          Chat
        </a>
      </div>
    </div>

    <div class="live-preview-stage" :class="{ 'is-embedded': embedded }">
      <template v-if="mode === 'youtube'">
        <iframe
          v-if="embedUrl"
          class="live-preview-iframe"
          :src="embedUrl"
          title="YouTube Live-Player"
          allow="autoplay; encrypted-media; picture-in-picture"
          allowfullscreen
        ></iframe>
        <div v-else class="live-preview-placeholder">
          <p>Kein aktiver YouTube-Broadcast verknüpft.</p>
          <button
            type="button"
            :class="embedded ? 'hw-mon-btn is-primary' : 'btn btn-ghost btn-sm'"
            @click="setMode('program')"
          >
            Zu PGM wechseln
          </button>
        </div>
      </template>
      <template v-else>
        <video
          ref="video"
          class="live-preview-video"
          playsinline
          muted
          :class="{ 'is-visible': isRunning }"
        ></video>
        <div v-if="!isRunning" class="live-preview-placeholder">
          <p v-if="!canPlay">Kein aktiver Stream.</p>
          <p v-else-if="status === 'unsupported' || status === 'error'">{{ error }}</p>
          <p v-else>Keine Vorschau.</p>
        </div>
      </template>
    </div>

    <div class="live-preview-actions" :class="{ 'is-embedded': embedded }">
      <div class="mon-mode-group" role="group" aria-label="Vorschau-Quelle">
        <button
          type="button"
          :class="[embedded ? 'hw-mon-btn' : 'btn btn-ghost btn-sm', { 'is-active': mode === 'program' }]"
          title="Echter YouTube-Programmausgang (inkl. Overlays, CRT &amp; Soundboard)"
          @click="setMode('program')"
        >
          PGM (YT)
        </button>
        <button
          type="button"
          :class="[embedded ? 'hw-mon-btn' : 'btn btn-ghost btn-sm', { 'is-active': mode === 'relay' }]"
          title="Unbearbeitetes Quellsignal (MpegTsRelay)"
          @click="setMode('relay')"
        >
          Rohsignal
        </button>
        <button
          type="button"
          :class="[embedded ? 'hw-mon-btn' : 'btn btn-ghost btn-sm', { 'is-active': mode === 'youtube' }]"
          :disabled="!embedUrl"
          :title="embedUrl ? 'Eingebetteter YouTube-Live-Player (End-to-End)' : 'Kein aktiver YouTube-Broadcast verbunden'"
          @click="setMode('youtube')"
        >
          YT-Player
        </button>
      </div>

      <template v-if="mode !== 'youtube'">
        <button
          type="button"
          :class="embedded ? 'hw-mon-btn is-primary' : 'btn btn-primary btn-sm'"
          :disabled="!canPlay"
          @click="isRunning ? stop() : start()"
        >
          <span v-if="status === 'connecting'" class="spinner" aria-hidden="true"></span>
          <svg v-else viewBox="0 0 24 24" width="13" height="13" fill="none" aria-hidden="true">
            <path v-if="!isRunning" d="m8 5 11 7-11 7V5Z" fill="currentColor" />
            <rect v-else x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />
          </svg>
          {{ isRunning ? 'Stoppen' : embedded ? 'Monitor ein' : 'Vorschau starten' }}
        </button>
        <button
          type="button"
          :class="embedded ? 'hw-mon-btn' : 'btn btn-ghost btn-sm'"
          :disabled="!isRunning"
          :aria-label="muted ? 'Ton einschalten' : 'Ton ausschalten'"
          @click="toggleMute"
        >
          {{ muted ? 'Ton an' : 'Ton aus' }}
        </button>
        <button
          type="button"
          :class="embedded ? 'hw-mon-btn' : 'btn btn-ghost btn-sm'"
          :disabled="!isRunning"
          aria-label="Vollbild"
          @click="fullscreen"
        >
          Vollbild
        </button>
        <button
          type="button"
          :class="embedded ? 'hw-mon-btn' : 'btn btn-ghost btn-sm'"
          :disabled="!canPlay"
          aria-label="Vorschau neu laden"
          @click="reload"
        >
          Reload
        </button>
      </template>
      <a
        v-if="embedded && chatUrl"
        :href="chatUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="hw-mon-btn"
        aria-label="YouTube-Live-Chat öffnen"
      >
        YT Chat ↗
      </a>
      <span v-if="isProgramFallback" class="mon-src-note">Fallback: Rohsignal</span>
      <span v-else-if="mode !== 'youtube' && isRunning" class="mon-src-note">
        {{ effectiveStreamSource === 'program' ? 'PGM · YT-Mix' : 'Rohsignal' }}
      </span>
      <span v-if="error && isRunning" class="muted small">{{ error }}</span>
    </div>
  </section>
</template>

<style scoped>
.live-preview-embedded {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
}
.live-preview-stage.is-embedded {
  border: 0;
  border-radius: 0;
  background: #020305;
  aspect-ratio: auto;
  flex: 1;
  min-height: 0;
}
.live-preview-actions.is-embedded {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  margin-top: 0;
  padding: 5px 8px;
  border-top: 1px solid var(--border);
  background: rgba(7, 8, 10, 0.85);
}
.hw-mon-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface-3);
  color: var(--text-muted);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  cursor: pointer;
}
.hw-mon-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-strong);
  text-decoration: none;
}
.hw-mon-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.hw-mon-btn.is-primary {
  background: var(--accent);
  border-color: var(--accent-hover);
  color: var(--on-accent);
}
.hw-mon-btn.is-active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.mon-mode-group {
  display: inline-flex;
  gap: 2px;
  padding-right: 4px;
  margin-right: 2px;
  border-right: 1px solid var(--border);
}
.mon-src-note {
  margin-left: auto;
  font-family: var(--mono);
  font-size: 9.5px;
  color: var(--text-dim);
}
.live-preview-iframe {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
  background: #000;
}
</style>
