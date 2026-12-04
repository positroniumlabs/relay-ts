<script setup lang="ts">
/**
 * Cockpit transport (#94).
 *
 * One control surface for whatever is on air: queue, playlist, single streamer
 * or a screen. Reads the unified `PlaybackState` from the store and calls the
 * `/api/playback/*` transport, which delegates to the existing controllers.
 */
import { computed, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { formatSeconds } from '@/src/utils/format';
import type { PlaybackSource } from '@/src/api/types';

const { store, applyQueue, refreshPlayback, refreshQueue, refreshStatus } = useStore();
const { pushToast } = useToast();

const busy = ref<string | null>(null);
const seekValue = ref(0);
const seeking = ref(false);

const playback = computed(() => store.playback);
const source = computed<PlaybackSource>(() => playback.value?.source ?? 'idle');
const hasQueueEntries = computed(() => (store.queue?.entries.length ?? 0) > 0);
const hasEnabledStreamers = computed(() => store.streamers.some((streamer) => streamer.enabled));
const currentLabel = computed(() => {
  if (playback.value?.current?.label) return playback.value.current.label;
  if (source.value === 'idle' && hasQueueEntries.value) {
    const first = store.queue?.entries[0];
    return first ? `Bereit: ${first.label}` : 'Nichts auf Sendung';
  }
  return null;
});
const nextLabel = computed(() => {
  if (playback.value?.next?.label) return playback.value.next.label;
  if (source.value === 'idle' && (store.queue?.entries.length ?? 0) > 1) {
    return store.queue?.entries[1]?.label ?? null;
  }
  return null;
});
const isPaused = computed(() => Boolean(playback.value?.paused));
const isPlaying = computed(() => Boolean(playback.value?.playing));
const canPlay = computed(
  () => source.value !== 'idle' || hasQueueEntries.value || hasEnabledStreamers.value,
);
const hasDuration = computed(() => (playback.value?.duration_seconds ?? 0) > 0);
const canStep = computed(() => source.value === 'queue' || source.value === 'playlist');
const canLoop = computed(() => source.value === 'queue' || hasQueueEntries.value);
const canHold = computed(() => source.value === 'queue' || source.value === 'playlist');
const isHeld = computed(() => Boolean(playback.value?.held));
const effectiveLoop = computed(() =>
  source.value === 'queue'
    ? (playback.value?.loop ?? 'off')
    : (store.queue?.loop_mode ?? (store.queue?.loop ? 'all' : 'off')),
);
const loopLabel = computed(() => {
  switch (effectiveLoop.value) {
    case 'all':
      return 'Loop alle';
    case 'one':
      return 'Loop eins';
    default:
      return 'Loop aus';
  }
});

const sourceLabel = computed(() => {
  switch (source.value) {
    case 'queue':
      return 'Queue';
    case 'playlist':
      return 'Playlist';
    case 'streamer':
      return 'Streamer';
    case 'screen':
      return 'Screen';
    default:
      return 'Bereit';
  }
});

watch(
  () => playback.value?.position_seconds,
  (position) => {
    if (position !== null && position !== undefined && !seeking.value) {
      seekValue.value = Math.round(position);
    }
  },
  { immediate: true },
);

async function run(key: string, action: () => Promise<unknown>, message?: string): Promise<void> {
  busy.value = key;
  try {
    const result = await action();
    if (result && typeof result === 'object' && 'queue' in result) {
      const q = (result as { queue?: Parameters<typeof applyQueue>[0] }).queue;
      if (q) applyQueue(q);
    }
    await Promise.allSettled([refreshPlayback(), refreshStatus(), refreshQueue()]);
    if (message) pushToast(message, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busy.value = null;
  }
}

function togglePlay(): void {
  if (isPaused.value) {
    void run('resume', () => api.playback.resume(), 'Wiedergabe fortgesetzt.');
    return;
  }
  if (isPlaying.value) {
    void run('pause', () => api.playback.pause(), 'Wiedergabe pausiert.');
    return;
  }
  void run('play', () => api.playback.play(), 'Wiedergabe gestartet.');
}

function step(direction: 'next' | 'previous'): void {
  void run(
    direction,
    () => (direction === 'next' ? api.playback.next() : api.playback.previous()),
    direction === 'next' ? 'Nächster Eintrag.' : 'Vorheriger Eintrag.',
  );
}

function stopPlayback(): void {
  void run('stop', () => api.playback.stop(), 'Wiedergabe gestoppt.');
}

/** Cycles off → all → one → off (#94). */
function cycleLoop(): void {
  const next =
    effectiveLoop.value === 'off' ? 'all' : effectiveLoop.value === 'all' ? 'one' : 'off';
  const message =
    next === 'all'
      ? 'Loop über alle Einträge.'
      : next === 'one'
        ? 'Aktueller Eintrag wird wiederholt.'
        : 'Loop deaktiviert.';
  void run('loop', () => api.playback.loop(next), message);
}

function toggleHold(): void {
  if (isHeld.value) {
    void run('release', () => api.playback.release(), 'Hold beendet.');
    return;
  }
  void run('hold', () => api.playback.hold(), 'Hold aktiv – kein automatischer Wechsel.');
}

function commitSeek(): void {
  seeking.value = false;
  void run('seek', () => api.playback.seek(seekValue.value));
}

function nudgeSeek(delta: number): void {
  const duration = playback.value?.duration_seconds ?? 0;
  const max = Math.max(0, duration - 0.5);
  const target = Math.max(0, Math.min(max, Math.round(seekValue.value + delta)));
  seekValue.value = target;
  void run('seek', () => api.playback.seek(target));
}
</script>

<template>
  <section class="playback-bar" aria-label="Wiedergabe-Steuerung">
    <div class="pb-now">
      <span class="pb-source mono">{{ sourceLabel }}</span>
      <strong class="pb-title">{{ currentLabel ?? 'Nichts auf Sendung' }}</strong>
      <span v-if="nextLabel" class="pb-next mono" :title="`Als Nächstes: ${nextLabel}`">
        → {{ nextLabel }}
      </span>
    </div>

    <div class="pb-controls" role="group" aria-label="Transport">
      <button
        type="button"
        class="btn btn-ghost btn-sm pb-btn"
        :disabled="!canStep || busy !== null"
        title="Vorheriger Eintrag"
        aria-label="Vorheriger Eintrag"
        @click="step('previous')"
      >
        <span v-if="busy === 'previous'" class="spinner" aria-hidden="true"></span>
        <span v-else aria-hidden="true">⏮</span>
      </button>
      <button
        type="button"
        class="btn btn-primary btn-sm pb-btn pb-play"
        :disabled="!canPlay || busy !== null"
        :title="isPaused ? 'Wiedergabe fortsetzen' : isPlaying ? 'Pausieren' : 'Abspielen'"
        :aria-label="isPaused ? 'Wiedergabe fortsetzen' : isPlaying ? 'Pausieren' : 'Abspielen'"
        @click="togglePlay"
      >
        <span v-if="busy === 'play' || busy === 'pause' || busy === 'resume'" class="spinner" aria-hidden="true"></span>
        <span v-else aria-hidden="true">{{ isPaused || !isPlaying ? '▶' : '❚❚' }}</span>
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-sm pb-btn"
        :disabled="!canStep || busy !== null"
        title="Nächster Eintrag"
        aria-label="Nächster Eintrag"
        @click="step('next')"
      >
        <span v-if="busy === 'next'" class="spinner" aria-hidden="true"></span>
        <span v-else aria-hidden="true">⏭</span>
      </button>
      <button
        type="button"
        class="btn btn-ghost btn-sm pb-btn"
        :disabled="source === 'idle' || busy !== null"
        title="Wiedergabe stoppen"
        aria-label="Wiedergabe stoppen"
        @click="stopPlayback"
      >
        <span v-if="busy === 'stop'" class="spinner" aria-hidden="true"></span>
        <span v-else aria-hidden="true">⏹</span>
      </button>
      <button
        v-if="canHold"
        type="button"
        class="btn btn-ghost btn-xs"
        :class="{ 'is-active': isHeld }"
        :aria-pressed="isHeld"
        :disabled="busy !== null"
        :title="isHeld ? 'Hold beenden' : 'Anhalten ohne den Eintrag zu verlieren'"
        @click="toggleHold"
      >
        {{ isHeld ? 'Hold aktiv' : 'Hold' }}
      </button>
      <button
        v-if="canLoop"
        type="button"
        class="btn btn-ghost btn-xs"
        :class="{ 'is-active': effectiveLoop !== 'off' }"
        :aria-pressed="effectiveLoop !== 'off'"
        :disabled="busy !== null"
        @click="cycleLoop"
      >
        {{ loopLabel }}
      </button>
    </div>

    <div v-if="hasDuration" class="pb-seek">
      <button
        type="button"
        class="btn btn-ghost btn-xs"
        :disabled="busy !== null"
        title="10 Sekunden zurück"
        @click="nudgeSeek(-10)"
      >
        −10s
      </button>
      <span class="mono">{{ formatSeconds(seekValue) }}</span>
      <input
        v-model.number="seekValue"
        type="range"
        min="0"
        :max="Math.floor(playback?.duration_seconds ?? 0)"
        step="1"
        :disabled="busy !== null"
        aria-label="Wiedergabeposition"
        @input="seeking = true"
        @change="commitSeek"
      />
      <span class="mono">{{ formatSeconds(playback?.duration_seconds ?? 0) }}</span>
      <button
        type="button"
        class="btn btn-ghost btn-xs"
        :disabled="busy !== null"
        title="10 Sekunden vor"
        @click="nudgeSeek(10)"
      >
        +10s
      </button>
    </div>
  </section>
</template>

<style scoped>
.playback-bar {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border: 1px solid var(--glass-border);
  border-top-color: var(--border-top);
  border-radius: var(--radius-card);
  background: linear-gradient(180deg, var(--glass-bg-strong), var(--glass-bg));
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  box-shadow: var(--elev-1), inset 0 1px 0 var(--border-top);
}

.pb-now {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex: 1 1 240px;
}

.pb-source {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  color: var(--text-dim);
  font-size: 9px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.pb-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pb-next {
  color: var(--text-dim);
  font-size: 9.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pb-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.pb-btn {
  min-width: 34px;
  justify-content: center;
}

.pb-play {
  min-width: 42px;
}

.pb-seek {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 180px;
  min-width: 0;
}

.pb-seek input {
  flex: 1;
  min-width: 80px;
  accent-color: var(--accent);
}

.pb-seek .mono {
  color: var(--text-dim);
  font-size: 9.5px;
  font-variant-numeric: tabular-nums;
}

@media (max-width: 640px) {
  .pb-now {
    flex-basis: 100%;
  }

  .pb-controls {
    flex: 1 1 100%;
    justify-content: space-between;
    flex-wrap: wrap;
  }

  .pb-btn {
    min-height: 38px;
  }

  .pb-seek {
    flex-basis: 100%;
  }
}
</style>
