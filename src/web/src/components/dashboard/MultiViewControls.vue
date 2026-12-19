<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { multiview } from '@/src/api/multiview';
import { media } from '@/src/api/media';
import type {
  MediaFile,
  MultiViewLayout,
  MultiViewSlotState,
  MultiViewState,
  PipCorner,
  Streamer,
} from '@/src/api/types';

const props = defineProps<{
  streamers: Streamer[];
  serverState?: MultiViewState | null;
}>();

const state = ref<MultiViewState>({
  layout: 'single',
  pipCorner: 'bottom_right',
  maxSlots: 4,
  slots: [0, 1, 2, 3].map((index) => ({
    index,
    sourceKind: null,
    streamerId: null,
    file: null,
    loop: index === 1,
    label: '',
    status: 'empty',
    audio: { muted: false, gain: index === 0 ? 100 : 0, solo: false },
    bitrateKbps: null,
  })),
  chatSource: 'primary',
});

const mediaFiles = ref<MediaFile[]>([]);
const slotInputKinds = ref<Array<'streamer' | 'file'>>(['streamer', 'streamer', 'streamer', 'streamer']);
const slotLoop = ref<boolean[]>([false, true, true, true]);
const busy = ref(false);
const errorMsg = ref<string | null>(null);

const LAYOUTS: Array<{ id: MultiViewLayout; label: string; title: string }> = [
  { id: 'single', label: '1×1', title: 'Einzelbild (Standard, Zero-Overhead)' },
  {
    id: 'studio_pip',
    label: 'Studio',
    title: 'Overlay-Studio Video-Ebenen (Hauptvideo + frei platziertes PiP-Video)',
  },
  { id: 'split_h', label: '2-H', title: '2er-Split nebeneinander' },
  { id: 'split_v', label: '2-V', title: '2er-Split übereinander' },
  { id: 'pip', label: 'PiP', title: 'Picture-in-Picture (festes Eck-Preset)' },
  { id: 'grid_4', label: '2×2', title: '4er-Raster (Grid)' },
];

const PIP_CORNERS: Array<{ id: PipCorner; label: string }> = [
  { id: 'top_left', label: '↖' },
  { id: 'top_right', label: '↗' },
  { id: 'bottom_left', label: '↙' },
  { id: 'bottom_right', label: '↘' },
];

const visibleSlots = computed<MultiViewSlotState[]>(() => {
  if (state.value.layout === 'single') return [];
  const count = state.value.layout === 'grid_4' ? Math.min(4, state.value.maxSlots) : Math.min(2, state.value.maxSlots);
  return state.value.slots.slice(0, count);
});

watch(
  () => props.serverState,
  (next) => {
    if (next) state.value = next;
  },
  { deep: true },
);

onMounted(async () => {
  await Promise.allSettled([
    multiview.get().then((res) => {
      state.value = res;
    }),
    media.list().then((res) => {
      mediaFiles.value = res.files ?? [];
    }),
  ]);
});

async function run(action: () => Promise<void>) {
  busy.value = true;
  errorMsg.value = null;
  try {
    await action();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : 'MultiView-Fehler';
  } finally {
    busy.value = false;
  }
}

async function selectLayout(layout: MultiViewLayout) {
  await run(async () => {
    state.value = await multiview.setLayout({ layout, pipCorner: state.value.pipCorner });
  });
}

async function selectPipCorner(corner: PipCorner) {
  await run(async () => {
    state.value = await multiview.setLayout({ layout: state.value.layout, pipCorner: corner });
  });
}

async function toggleChatSource() {
  const next = state.value.chatSource === 'primary' ? 'all' : 'primary';
  await run(async () => {
    state.value = await multiview.setLayout({ layout: state.value.layout, chatSource: next });
  });
}

async function swapPrimary() {
  await run(async () => {
    state.value = await multiview.swap(0, 1);
  });
}

async function assignSlot(index: number, streamerId: string) {
  if (!streamerId) return;
  const streamer = props.streamers.find((s) => s.id === streamerId);
  await run(async () => {
    const updated = await multiview.assignSlot(index, streamerId, streamer?.name);
    state.value.slots[index] = updated;
  });
}

async function assignFile(index: number, filename: string) {
  if (!filename) return;
  await run(async () => {
    const updated = await multiview.assignFileSlot(index, filename, slotLoop.value[index] ?? true);
    state.value.slots[index] = updated;
  });
}

async function clearSlot(index: number) {
  await run(async () => {
    const updated = await multiview.clearSlot(index);
    state.value.slots[index] = updated;
  });
}

async function patchAudio(
  index: number,
  patch: Partial<{ muted: boolean; solo: boolean; gain: number }>,
) {
  await run(async () => {
    const updated = await multiview.updateAudio(index, patch);
    state.value.slots[index] = updated;
  });
}

function slotHeading(index: number): string {
  if (index === 0) return 'S1 · Haupt';
  if (index === 1) return 'S2 · PiP';
  return `S${index + 1}`;
}

function statusLabel(status: MultiViewSlotState['status']): string {
  switch (status) {
    case 'live':
      return 'LIVE';
    case 'reconnecting':
      return 'RECONN';
    case 'connecting':
      return 'VERBINDE';
    default:
      return 'LEER';
  }
}
</script>

<template>
  <section class="mv-panel" aria-label="MultiView-Steuerung">
    <div class="mv-bar">
      <span class="mv-title mono">MULTIVIEW</span>
      <div class="mv-group" role="group" aria-label="MultiView-Layout">
        <button
          v-for="item in LAYOUTS"
          :key="item.id"
          type="button"
          class="mv-btn"
          :class="{ 'is-active': state.layout === item.id }"
          :aria-pressed="state.layout === item.id"
          :title="item.title"
          :disabled="busy"
          @click="selectLayout(item.id)"
        >
          {{ item.label }}
        </button>
      </div>

      <template v-if="state.layout === 'pip'">
        <div class="mv-group" role="group" aria-label="PiP-Ecke">
          <button
            v-for="c in PIP_CORNERS"
            :key="c.id"
            type="button"
            class="mv-btn mv-corner"
            :class="{ 'is-active': state.pipCorner === c.id }"
            :aria-pressed="state.pipCorner === c.id"
            :aria-label="`PiP-Ecke ${c.id}`"
            :disabled="busy"
            @click="selectPipCorner(c.id)"
          >
            {{ c.label }}
          </button>
        </div>
      </template>

      <template v-if="state.layout !== 'single'">
        <button
          type="button"
          class="mv-btn"
          :disabled="busy"
          title="Haupt- und PiP-Slot ohne Sink-Neustart tauschen"
          @click="swapPrimary"
        >
          ⇄ Swap 1↔2
        </button>
        <button
          type="button"
          class="mv-btn"
          :class="{ 'is-active': state.chatSource === 'all' }"
          :aria-pressed="state.chatSource === 'all'"
          :disabled="busy"
          title="Live-Chat nur vom Haupt-Slot oder aus allen aktiven Slots"
          @click="toggleChatSource"
        >
          Chat: {{ state.chatSource === 'all' ? 'Alle' : 'Fokus' }}
        </button>
      </template>
    </div>

    <div v-if="errorMsg" class="mv-error" role="alert">{{ errorMsg }}</div>

    <div v-if="visibleSlots.length > 0" class="mv-slots">
      <div v-for="slot in visibleSlots" :key="slot.index" class="mv-slot">
        <div class="mv-slot-head">
          <span class="mv-slot-num mono">{{ slotHeading(slot.index) }}</span>
          <span class="mv-badge mono" :class="`is-${slot.status}`">
            {{ statusLabel(slot.status) }}
          </span>
          <span v-if="slot.sourceKind === 'file'" class="mv-kind mono">VIDEO</span>
          <span v-if="slot.bitrateKbps" class="mv-br mono">
            {{ Math.round(slot.bitrateKbps) }}k
          </span>
          <button
            v-if="slot.streamerId || slot.file"
            type="button"
            class="mv-clear"
            :aria-label="`Slot ${slot.index + 1} leeren`"
            :disabled="busy"
            @click="clearSlot(slot.index)"
          >
            ×
          </button>
        </div>

        <div class="mv-slot-body">
          <span v-if="slot.streamerId || slot.file" class="mv-slot-name" :title="slot.label">
            {{ slot.label }}
          </span>
          <template v-else>
            <div class="mv-kind-toggle" role="group" :aria-label="`Quellentyp Slot ${slot.index + 1}`">
              <button
                type="button"
                class="mv-btn sm"
                :class="{ 'is-active': slotInputKinds[slot.index] === 'streamer' }"
                :aria-pressed="slotInputKinds[slot.index] === 'streamer'"
                @click="slotInputKinds[slot.index] = 'streamer'"
              >
                Live
              </button>
              <button
                type="button"
                class="mv-btn sm"
                :class="{ 'is-active': slotInputKinds[slot.index] === 'file' }"
                :aria-pressed="slotInputKinds[slot.index] === 'file'"
                @click="slotInputKinds[slot.index] = 'file'"
              >
                Video
              </button>
              <label v-if="slotInputKinds[slot.index] === 'file'" class="mv-loop">
                <input v-model="slotLoop[slot.index]" type="checkbox" />
                Loop
              </label>
            </div>
            <select
              v-if="slotInputKinds[slot.index] === 'streamer'"
              class="mv-select"
              :aria-label="`Streamer für Slot ${slot.index + 1} wählen`"
              :disabled="busy"
              @change="assignSlot(slot.index, ($event.target as HTMLSelectElement).value)"
            >
              <option value="">Streamer wählen…</option>
              <option v-for="s in streamers" :key="s.id" :value="s.id">
                {{ s.name }}
              </option>
            </select>
            <select
              v-else
              class="mv-select"
              :aria-label="`Video für Slot ${slot.index + 1} wählen`"
              :disabled="busy"
              @change="assignFile(slot.index, ($event.target as HTMLSelectElement).value)"
            >
              <option value="">Video wählen…</option>
              <option v-for="f in mediaFiles" :key="f.filename" :value="f.filename">
                {{ f.filename }}
              </option>
            </select>
          </template>
        </div>

        <div class="mv-slot-audio">
          <button
            type="button"
            class="mv-btn sm"
            :class="{ 'is-danger': slot.audio.muted }"
            :aria-pressed="slot.audio.muted"
            :aria-label="`Slot ${slot.index + 1} stummschalten`"
            :disabled="busy"
            @click="patchAudio(slot.index, { muted: !slot.audio.muted })"
          >
            M
          </button>
          <button
            type="button"
            class="mv-btn sm"
            :class="{ 'is-warn': slot.audio.solo }"
            :aria-pressed="slot.audio.solo"
            :aria-label="`Slot ${slot.index + 1} Solo`"
            :disabled="busy"
            @click="patchAudio(slot.index, { solo: !slot.audio.solo })"
          >
            S
          </button>
          <input
            type="range"
            class="mv-gain"
            min="0"
            max="150"
            step="5"
            :value="slot.audio.gain"
            :aria-label="`Lautstärke Slot ${slot.index + 1}`"
            :disabled="busy"
            @change="patchAudio(slot.index, { gain: Number(($event.target as HTMLInputElement).value) })"
          />
          <span class="mv-gain-val mono">{{ slot.audio.gain }}%</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.mv-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px;
  background: var(--surface-1);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  min-width: 0;
}

.mv-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.mv-title {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--text-dim);
  margin-right: 4px;
}

.mv-group {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
}

.mv-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface-2);
  color: var(--text);
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
}

.mv-btn.sm {
  height: 22px;
  min-width: 24px;
  padding: 0 5px;
  font-size: 10px;
}

.mv-btn.is-active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.mv-btn.is-danger {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}

.mv-btn.is-warn {
  background: var(--warning-soft);
  border-color: var(--warning-border);
  color: var(--warning);
}

.mv-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.mv-error {
  padding: 4px 8px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-control);
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 11px;
}

.mv-slots {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 6px;
}

.mv-slot {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 8px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  min-width: 0;
}

.mv-slot-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
}

.mv-slot-num {
  font-weight: 800;
  color: var(--text-strong);
}

.mv-badge,
.mv-kind {
  padding: 1px 5px;
  border-radius: 2px;
  font-size: 9px;
  font-weight: 700;
  background: var(--surface-3);
  color: var(--text-muted);
}

.mv-badge.is-live {
  background: var(--success-soft);
  color: var(--success);
}

.mv-badge.is-reconnecting {
  background: var(--warning-soft);
  color: var(--warning);
}

.mv-kind {
  background: var(--info-soft);
  color: var(--info);
}

.mv-br {
  color: var(--text-dim);
  margin-left: auto;
}

.mv-clear {
  margin-left: auto;
  border: 1px solid var(--border);
  border-radius: 2px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  line-height: 1;
  padding: 1px 5px;
}

.mv-br + .mv-clear {
  margin-left: 0;
}

.mv-slot-body {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.mv-kind-toggle {
  display: flex;
  align-items: center;
  gap: 4px;
}

.mv-loop {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: var(--text-muted);
  margin-left: auto;
}

.mv-slot-name {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.mv-select {
  width: 100%;
  height: 26px;
  background: var(--oled, #07080a);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  font-size: 11px;
  padding: 0 6px;
}

.mv-slot-audio {
  display: flex;
  align-items: center;
  gap: 4px;
}

.mv-gain {
  flex: 1;
  min-width: 50px;
}

.mv-gain-val {
  font-size: 10px;
  color: var(--text-muted);
  min-width: 32px;
  text-align: right;
}
</style>
