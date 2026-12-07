<script setup lang="ts">
import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import { confirmAction } from '@/src/composables/useConfirm';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { formatBitrate, formatFps, formatSeconds } from '@/src/utils/format';

const { store, applyQueue, refreshPlayback, refreshQueue, refreshStatus } = useStore();
const { pushToast } = useToast();

const busy = ref(false);

const playback = computed(() => store.playback);
const queue = computed(() => store.queue);
const status = computed(() => store.status);

const tallyState = computed<'pgm' | 'hold' | 'idle'>(() => {
  if (playback.value?.paused || status.value?.state === 'paused' || playback.value?.held) return 'hold';
  if (status.value?.state === 'live' || playback.value?.playing) return 'pgm';
  return 'idle';
});

const currentLabel = computed(() => {
  if (playback.value?.current?.label) return playback.value.current.label;
  if (status.value?.active_streamer_name) return status.value.active_streamer_name;
  const first = queue.value?.entries[0];
  return first ? `Bereit: ${first.label}` : 'Kein aktives Signal';
});

const remainingText = computed(() => {
  const dur = playback.value?.duration_seconds;
  const pos = playback.value?.position_seconds ?? 0;
  if (dur && dur > 0) {
    return `-${formatSeconds(Math.max(0, dur - pos))}`;
  }
  return tallyState.value === 'pgm' ? 'ON AIR' : tallyState.value === 'hold' ? 'HOLD' : 'IDLE';
});

const hasDuration = computed(() => (playback.value?.duration_seconds ?? 0) > 0);

const loopMode = computed<'off' | 'all' | 'one'>(
  () => queue.value?.loop_mode ?? (queue.value?.loop ? 'all' : 'off'),
);
const loopLabel = computed(() => {
  switch (loopMode.value) {
    case 'all':
      return '🔁 ALLE';
    case 'one':
      return '🔂 EINS';
    default:
      return '🔁 AUS';
  }
});

function cycleLoop(): void {
  const next = loopMode.value === 'off' ? 'all' : loopMode.value === 'all' ? 'one' : 'off';
  const msg =
    next === 'all'
      ? 'Queue-Loop: Alle Einträge.'
      : next === 'one'
        ? 'Queue-Loop: Aktueller Eintrag.'
        : 'Queue-Loop deaktiviert.';
  void runDockAction(() => api.playback.loop(next), msg);
}

const clipProgressPct = computed(() => {
  const dur = playback.value?.duration_seconds ?? 0;
  const pos = playback.value?.position_seconds ?? 0;
  if (dur <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((pos / dur) * 100)));
});

const vuLevel = computed(() => {
  if (!status.value?.sink.running) return { l: 0, r: 0 };
  const kbps = status.value.sink.bitrate_kbps ?? 0;
  const ratio = Math.min(1, Math.max(0.25, kbps / 4500));
  const l = Math.round(ratio * 13);
  const r = Math.max(1, l - 1);
  return { l, r };
});

async function runDockAction(fn: () => Promise<unknown>, toastMsg?: string): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    const res = await fn();
    if (res && typeof res === 'object' && 'queue' in res) {
      const q = (res as { queue?: Parameters<typeof applyQueue>[0] }).queue;
      if (q) applyQueue(q);
    }
    await Promise.allSettled([refreshPlayback(), refreshQueue(), refreshStatus()]);
    if (toastMsg) pushToast(toastMsg, 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}

function nudgeSeek(delta: number): void {
  const dur = playback.value?.duration_seconds ?? 0;
  const pos = playback.value?.position_seconds ?? 0;
  if (dur <= 0) return;
  const target = Math.max(0, Math.min(dur - 0.5, Math.round(pos + delta)));
  void runDockAction(() => api.playback.seek(target));
}

async function stopWithConfirm(): Promise<void> {
  const st = status.value?.state;
  const isActiveLive = st === 'live' || st === 'reconnecting' || st === 'starting';
  if (isActiveLive) {
    const ok = await confirmAction(
      'Aktiven Live-Stream wirklich stoppen? Der Ausgang wird beendet.',
      { title: 'Stream stoppen', confirmLabel: 'Jetzt stoppen', tone: 'danger' },
    );
    if (!ok) return;
  }
  await runDockAction(() => api.playback.stop(), 'Wiedergabe gestoppt.');
}
</script>

<template>
  <section
    class="wb-bottom-dock"
    :class="`is-${tallyState}`"
    aria-label="Globaler Transport und NLE-Timeline"
  >
    <!-- 1. Transport-Modul -->
    <div class="wb-dock-mod wb-dock-transport">
      <div class="wb-oled-row">
        <span class="wb-oled-title mono" :title="currentLabel">
          {{ tallyState === 'pgm' ? 'PGM:' : tallyState === 'hold' ? 'HOLD:' : 'IDLE:' }} {{ currentLabel }}
        </span>
        <span class="wb-oled-remain mono tabular" :class="`is-${tallyState}`">{{ remainingText }}</span>
      </div>
      <div class="wb-tp-keys">
        <button
          type="button"
          class="hw-btn sm"
          title="Vorheriger Eintrag"
          :disabled="busy"
          @click="runDockAction(() => api.playback.previous())"
        >
          ⏮
        </button>
        <button
          type="button"
          class="hw-btn sm hw-hold"
          title="Hold / Pausenscreen"
          :disabled="busy"
          @click="runDockAction(() => api.playback.pause(), 'Hold / Pausenscreen aktiv.')"
        >
          ❚❚ Hold
        </button>
        <button
          type="button"
          class="hw-btn sm hw-pvw"
          title="Live / Fortsetzen"
          :disabled="busy"
          @click="runDockAction(() => (playback?.paused ? api.playback.resume() : api.playback.play()))"
        >
          ▶ Take
        </button>
        <button
          type="button"
          class="hw-btn sm"
          title="Nächster Eintrag"
          :disabled="busy"
          @click="runDockAction(() => api.playback.next())"
        >
          ⏭
        </button>
        <button
          type="button"
          class="hw-btn sm hw-loop"
          :class="{ 'is-active': loopMode !== 'off' }"
          title="Regie-Queue Loop-Modus wechseln (Aus → Alle → Eins)"
          :disabled="busy"
          @click="cycleLoop"
        >
          {{ loopLabel }}
        </button>
        <button
          v-if="hasDuration"
          type="button"
          class="hw-btn sm hide-mob-dock"
          :disabled="busy"
          @click="nudgeSeek(-10)"
        >
          −10s
        </button>
        <button
          v-if="hasDuration"
          type="button"
          class="hw-btn sm hide-mob-dock"
          :disabled="busy"
          @click="nudgeSeek(10)"
        >
          +10s
        </button>
        <span class="wb-tp-sep" aria-hidden="true"></span>
        <button
          type="button"
          class="hw-btn sm hw-stop"
          title="Stream stoppen (erfordert Bestätigung im Live-Betrieb)"
          :disabled="busy"
          @click="stopWithConfirm"
        >
          ⏹ Stopp
        </button>
      </div>
    </div>

    <!-- 2. Horizontale NLE-Regie-Timeline -->
    <div class="wb-dock-mod wb-dock-timeline">
      <div class="wb-tl-head mono">
        <span>NLE-TIMELINE · {{ queue?.entries.length ?? 0 }} CUES</span>
        <RouterLink to="/" class="wb-tl-link">+ CUE / REGIE</RouterLink>
      </div>
      <div v-if="(queue?.entries.length ?? 0) > 0" class="wb-nle-track">
        <button
          v-for="(entry, idx) in queue?.entries ?? []"
          :key="entry.id"
          type="button"
          class="wb-nle-clip"
          :class="{
            'is-pgm': queue?.index === idx && queue?.playing,
            'is-pvw': queue?.index !== null && queue?.index !== undefined && idx === queue.index + 1,
            'is-done': queue?.index !== null && queue?.index !== undefined && idx < queue.index,
            'is-slate': entry.kind === 'screen',
          }"
          @click="runDockAction(() => api.queue.play(idx))"
        >
          <small class="mono">
            {{ String(idx + 1).padStart(2, '0') }} ·
            {{
              queue?.index === idx && queue?.playing
                ? 'PGM LÄUFT'
                : queue?.index !== null && queue?.index !== undefined && idx === queue.index + 1
                  ? 'PVW NEXT'
                  : entry.kind === 'screen'
                    ? 'SLATE'
                    : entry.kind.toUpperCase()
            }}
          </small>
          <strong :title="entry.label">{{ entry.label }}</strong>
          <div v-if="queue?.index === idx && queue?.playing && hasDuration" class="wb-clip-prog">
            <i :style="{ width: `${clipProgressPct}%` }"></i>
          </div>
        </button>
      </div>
      <div v-else-if="store.streamers.length > 0" class="wb-nle-track">
        <button
          v-for="(streamer, idx) in store.streamers.slice(0, 6)"
          :key="streamer.id"
          type="button"
          class="wb-nle-clip"
          :class="{ 'is-pvw': streamer.status.online }"
          :disabled="busy"
          :title="`${streamer.name} direkt starten`"
          @click="runDockAction(() => api.playback.enqueue(streamer.id, 'now'), `${streamer.name} gestartet.`)"
        >
          <small class="mono">{{ String(idx + 1).padStart(2, '0') }} · {{ streamer.status.online ? 'LIVE BEREIT' : 'STANDBY' }}</small>
          <strong :title="streamer.name">{{ streamer.name }}</strong>
        </button>
      </div>
      <div v-else class="wb-nle-track">
        <div class="wb-nle-clip is-empty-slot">
          <small class="mono">01 · BEREIT</small>
          <strong>Timeline leer — Quelle via +Q einreihen</strong>
        </div>
      </div>
    </div>

    <!-- 3. Master Output & 16-Segment Stereo LED VU-Meter -->
    <div class="wb-dock-mod wb-dock-master">
      <div class="wb-vu-wrap" aria-label="Audio Master VU-Meter">
        <div class="wb-vu-row mono">
          <span>L</span>
          <div class="wb-vu-segs">
            <span
              v-for="seg in 16"
              :key="`l-${seg}`"
              class="wb-vu-seg"
              :class="{
                g: seg <= 11,
                a: seg > 11 && seg <= 14,
                r: seg > 14,
                lit: seg <= vuLevel.l,
              }"
            ></span>
          </div>
        </div>
        <div class="wb-vu-row mono">
          <span>R</span>
          <div class="wb-vu-segs">
            <span
              v-for="seg in 16"
              :key="`r-${seg}`"
              class="wb-vu-seg"
              :class="{
                g: seg <= 11,
                a: seg > 11 && seg <= 14,
                r: seg > 14,
                lit: seg <= vuLevel.r,
              }"
            ></span>
          </div>
        </div>
      </div>
      <div class="wb-oled-meta mono">
        <span>{{ formatBitrate(status?.sink.bitrate_kbps) }} · {{ formatFps(status?.sink.fps) }}</span>
        <span>BUF {{ formatSeconds(status?.relay.buffer_seconds) }}</span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.wb-bottom-dock {
  /* Pins to the viewport bottom on scrolling (non-cockpit) pages and
     settles back into flow at the page end. The cockpit layout keeps
     its own fixed-height shell where this is a no-op. */
  position: sticky;
  bottom: 0;
  z-index: 45;
  display: grid;
  grid-template-columns: minmax(240px, clamp(260px, 24vw, 360px)) minmax(0, 1fr) clamp(210px, 18vw, 260px);
  gap: 1px;
  background: var(--border);
  border-top: 1px solid var(--border);
  flex-shrink: 0;
}

.wb-dock-mod {
  background: var(--surface-1);
  padding: 6px 10px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 5px;
  min-width: 0;
}

.wb-oled-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: var(--oled, #07080a);
  border: 1px solid var(--border);
  padding: 3px 7px;
  border-radius: var(--radius-control);
  font-size: 10.5px;
}

.wb-oled-title {
  color: var(--text-strong);
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wb-oled-remain {
  font-weight: 700;
  flex-shrink: 0;
}
.wb-oled-remain.is-pgm { color: var(--tally-red, #ef4444); }
.wb-oled-remain.is-hold { color: var(--tally-amber, #f59e0b); }
.wb-oled-remain.is-idle { color: var(--text-dim); }

.wb-tp-keys {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
  align-items: center;
}
.wb-tp-sep {
  width: 1px;
  height: 18px;
  background: var(--border-strong);
  margin: 0 3px;
}

.hw-btn.sm {
  height: 26px;
  padding: 0 8px;
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 600;
  border-radius: var(--radius-control);
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  color: var(--text);
}
.hw-btn.hw-stop {
  background: var(--surface-3);
  border-color: var(--border-strong);
  color: var(--text);
}
.hw-btn.hw-stop:hover:not(:disabled) {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}
.hw-btn.hw-pvw {
  background: var(--tally-green, #10b981);
  border-color: var(--tally-green);
  color: #022116;
  font-weight: 700;
}
.hw-btn.hw-hold {
  background: var(--tally-amber, #f59e0b);
  border-color: var(--tally-amber);
  color: #1a1000;
  font-weight: 700;
}
.hw-btn.hw-loop.is-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-text);
}

.wb-tl-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 9.5px;
  color: var(--text-dim);
  letter-spacing: 0.06em;
}
.wb-tl-link {
  color: var(--accent-text);
  font-weight: 700;
}

.wb-nle-track {
  display: flex;
  gap: 5px;
  overflow-x: auto;
  padding-bottom: 2px;
  scrollbar-width: thin;
}

.wb-nle-clip {
  min-width: 140px;
  max-width: 190px;
  padding: 4px 8px;
  background: var(--surface-2);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex-shrink: 0;
}
.wb-nle-clip.is-pgm {
  border-color: var(--tally-red, #ef4444);
  background: var(--tally-red-soft);
}
.wb-nle-clip.is-pvw {
  border-color: var(--tally-green, #10b981);
  background: var(--tally-green-soft);
}
.wb-nle-clip.is-done {
  opacity: 0.48;
}
.wb-nle-clip.is-slate {
  border-color: var(--tally-amber, #f59e0b);
  background: var(--tally-amber-soft);
}
.wb-nle-clip.is-empty-slot {
  min-width: min(240px, 100%);
  max-width: none;
  border-style: dashed;
  opacity: 0.72;
}
.wb-nle-clip small {
  font-size: 9px;
  color: var(--text-dim);
  letter-spacing: 0.04em;
}
.wb-nle-clip strong {
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-clip-prog {
  height: 2px;
  background: rgba(255, 255, 255, 0.12);
  margin-top: 2px;
}
.wb-clip-prog i {
  display: block;
  height: 100%;
  background: var(--tally-red, #ef4444);
}

.wb-nle-empty {
  font-size: 10.5px;
  color: var(--text-dim);
  padding: 6px 0;
}

.wb-vu-wrap {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.wb-vu-row {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 9.5px;
  color: var(--text-dim);
}
.wb-vu-segs {
  display: grid;
  grid-template-columns: repeat(16, 1fr);
  gap: 2px;
  flex: 1;
}
.wb-vu-seg {
  height: 6px;
  background: var(--border);
  border-radius: 1px;
}
.wb-vu-seg.g.lit { background: var(--success); }
.wb-vu-seg.a.lit { background: var(--warning); }
.wb-vu-seg.r.lit { background: var(--danger); }

.wb-oled-meta {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 6px;
  font-size: 10px;
  color: var(--text-dim);
  background: var(--oled, #07080a);
  border: 1px solid var(--border);
  padding: 2px 6px;
  border-radius: var(--radius-control);
}

@media (max-width: 1024px) {
  .wb-bottom-dock {
    grid-template-columns: minmax(0, 1fr) minmax(200px, 250px);
  }
  .wb-dock-timeline {
    grid-column: 1 / -1;
    order: 3;
  }
}

@media (max-width: 640px) {
  .wb-bottom-dock {
    grid-template-columns: 1fr;
    /* Sticky on mobile as well: floats above the fixed tab bar, aligned
       with the overlay-studio save bar geometry. */
    bottom: calc(56px + env(safe-area-inset-bottom));
  }
  .wb-dock-master,
  .wb-dock-timeline,
  .hide-mob-dock {
    display: none;
  }
}
</style>
