<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { multiview } from '@/src/api/multiview';
import { media } from '@/src/api/media';
import type { MediaFile, MultiViewSlotState, MultiViewState, Streamer } from '@/src/api/types';
import { useStore } from '@/src/composables/useStore';

const props = defineProps<{
  activeVideoSource: 'primary' | 'pip';
}>();

const { store, refreshStreamers } = useStore();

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
const busy = ref(false);
const errorMsg = ref<string | null>(null);
const selectedKind = ref<'streamer' | 'file'>('streamer');
const selectedStreamerId = ref('');
const selectedFile = ref('');
const fileLoop = ref(true);

const slotIndex = computed(() => (props.activeVideoSource === 'pip' ? 1 : 0));
const mainSlot = computed<MultiViewSlotState>(() => state.value.slots[0]!);
const pipSlot = computed<MultiViewSlotState>(() => state.value.slots[1]!);
const activeSlot = computed<MultiViewSlotState>(() =>
  slotIndex.value === 1 ? pipSlot.value : mainSlot.value,
);
const streamers = computed<Streamer[]>(() => store.streamers);

onMounted(async () => {
  await Promise.allSettled([
    refreshStreamers(),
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
    errorMsg.value = err instanceof Error ? err.message : 'Fehler beim Aktualisieren';
  } finally {
    busy.value = false;
  }
}

async function startSelected() {
  await run(async () => {
    // Auto-switch to studio_pip when starting a PiP source from single mode
    if (slotIndex.value === 1 && state.value.layout === 'single') {
      state.value = await multiview.setLayout({ layout: 'studio_pip' });
    }
    if (selectedKind.value === 'file') {
      if (!selectedFile.value) return;
      const updated = await multiview.assignFileSlot(
        slotIndex.value,
        selectedFile.value,
        fileLoop.value,
      );
      state.value.slots[slotIndex.value] = updated;
    } else {
      if (!selectedStreamerId.value) return;
      const st = streamers.value.find((s) => s.id === selectedStreamerId.value);
      const updated = await multiview.assignSlot(slotIndex.value, selectedStreamerId.value, st?.name);
      state.value.slots[slotIndex.value] = updated;
    }
  });
}

async function clearActiveSlot() {
  await run(async () => {
    const updated = await multiview.clearSlot(slotIndex.value);
    state.value.slots[slotIndex.value] = updated;
  });
}

async function swapMainAndPip() {
  await run(async () => {
    state.value = await multiview.swap(0, 1);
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
</script>

<template>
  <div class="spip-box" aria-label="Live-Quelle und Lautstärke">
    <div class="spip-head">
      <span class="spip-title">
        {{ activeVideoSource === 'pip' ? 'PiP-Quelle (Slot 2)' : 'Hauptquelle (Slot 1)' }}
      </span>
      <span class="spip-status mono" :class="`is-${activeSlot.status}`">
        {{ activeSlot.label || 'Nicht belegt' }}
      </span>
    </div>

    <div class="spip-kind" role="group" aria-label="Quellentyp">
      <button
        type="button"
        class="chip"
        :class="{ 'is-active': selectedKind === 'streamer' }"
        :aria-pressed="selectedKind === 'streamer'"
        @click="selectedKind = 'streamer'"
      >
        TikTok-Live
      </button>
      <button
        type="button"
        class="chip"
        :class="{ 'is-active': selectedKind === 'file' }"
        :aria-pressed="selectedKind === 'file'"
        @click="selectedKind = 'file'"
      >
        Lokales Video
      </button>
    </div>

    <div class="spip-picker">
      <select
        v-if="selectedKind === 'streamer'"
        v-model="selectedStreamerId"
        aria-label="Streamer auswählen"
        :disabled="busy"
      >
        <option value="">Streamer wählen…</option>
        <option v-for="s in streamers" :key="s.id" :value="s.id">
          {{ s.name }}{{ s.status.online ? ' (LIVE)' : '' }}
        </option>
      </select>
      <template v-else>
        <select
          v-model="selectedFile"
          aria-label="Videodatei auswählen"
          :disabled="busy"
        >
          <option value="">Video aus Mediathek wählen…</option>
          <option v-for="f in mediaFiles" :key="f.filename" :value="f.filename">
            {{ f.filename }}
          </option>
        </select>
        <label class="spip-loop">
          <input v-model="fileLoop" type="checkbox" />
          <span>Endlosschleife (Loop)</span>
        </label>
      </template>
    </div>

    <div class="spip-actions">
      <button
        type="button"
        class="btn btn-primary btn-sm"
        :disabled="busy || (selectedKind === 'streamer' ? !selectedStreamerId : !selectedFile)"
        @click="startSelected"
      >
        ▶ {{ activeVideoSource === 'pip' ? 'Im PiP starten' : 'Als Hauptquelle starten' }}
      </button>
      <button
        v-if="activeSlot.streamerId || activeSlot.file"
        type="button"
        class="btn btn-secondary btn-sm"
        :disabled="busy"
        @click="clearActiveSlot"
      >
        ■ Leeren
      </button>
      <button
        type="button"
        class="btn btn-secondary btn-sm"
        :disabled="busy"
        title="Haupt- und PiP-Quelle inkl. Ton ohne RTMP-Abbruch tauschen"
        @click="swapMainAndPip"
      >
        ⇄ Haupt ↔ PiP
      </button>
    </div>

    <div v-if="errorMsg" class="spip-error" role="alert">{{ errorMsg }}</div>

    <div class="spip-mixer">
      <div class="spip-ch">
        <span class="spip-ch-label">Haupt (S1)</span>
        <button
          type="button"
          class="spip-abtn"
          :class="{ 'is-danger': mainSlot.audio.muted }"
          :aria-pressed="mainSlot.audio.muted"
          aria-label="Hauptquelle stummschalten"
          :disabled="busy"
          @click="patchAudio(0, { muted: !mainSlot.audio.muted })"
        >
          M
        </button>
        <button
          type="button"
          class="spip-abtn"
          :class="{ 'is-warn': mainSlot.audio.solo }"
          :aria-pressed="mainSlot.audio.solo"
          aria-label="Hauptquelle Solo"
          :disabled="busy"
          @click="patchAudio(0, { solo: !mainSlot.audio.solo })"
        >
          S
        </button>
        <input
          type="range"
          min="0"
          max="150"
          step="5"
          :value="mainSlot.audio.gain"
          aria-label="Lautstärke Hauptquelle"
          :disabled="busy"
          @change="patchAudio(0, { gain: Number(($event.target as HTMLInputElement).value) })"
        />
        <span class="mono spip-val">{{ mainSlot.audio.gain }}%</span>
      </div>

      <div class="spip-ch">
        <span class="spip-ch-label">PiP (S2)</span>
        <button
          type="button"
          class="spip-abtn"
          :class="{ 'is-danger': pipSlot.audio.muted }"
          :aria-pressed="pipSlot.audio.muted"
          aria-label="PiP-Quelle stummschalten"
          :disabled="busy"
          @click="patchAudio(1, { muted: !pipSlot.audio.muted })"
        >
          M
        </button>
        <button
          type="button"
          class="spip-abtn"
          :class="{ 'is-warn': pipSlot.audio.solo }"
          :aria-pressed="pipSlot.audio.solo"
          aria-label="PiP-Quelle Solo"
          :disabled="busy"
          @click="patchAudio(1, { solo: !pipSlot.audio.solo })"
        >
          S
        </button>
        <input
          type="range"
          min="0"
          max="150"
          step="5"
          :value="pipSlot.audio.gain"
          aria-label="Lautstärke PiP-Quelle"
          :disabled="busy"
          @change="patchAudio(1, { gain: Number(($event.target as HTMLInputElement).value) })"
        />
        <span class="mono spip-val">{{ pipSlot.audio.gain }}%</span>
      </div>
    </div>

    <p class="field-hint" style="margin: 0">
      Neue PiP-Quellen starten standardmäßig mit <strong>0 %</strong> Lautstärke und lassen sich hier
      oder im Cockpit (F1) live regeln. Startet man eine PiP-Quelle aus dem 1×1-Modus, schaltet
      RELAY automatisch auf <strong>Studio-PiP</strong>.
    </p>
  </div>
</template>

<style scoped>
.spip-box {
  grid-column: 1 / -1;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
}

.spip-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}

.spip-title {
  font-size: 12px;
  font-weight: 700;
  color: var(--text-strong);
}

.spip-status {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: 2px;
  background: var(--surface-3);
  color: var(--text-muted);
}

.spip-status.is-live {
  background: var(--success-soft);
  color: var(--success);
}

.spip-status.is-reconnecting {
  background: var(--warning-soft);
  color: var(--warning);
}

.spip-kind,
.spip-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.chip.is-active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}

.spip-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.spip-loop {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.spip-error {
  font-size: 11px;
  padding: 4px 8px;
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-control);
  background: var(--danger-soft);
  color: var(--danger);
}

.spip-mixer {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}

.spip-ch {
  display: flex;
  align-items: center;
  gap: 6px;
}

.spip-ch-label {
  font-size: 11px;
  font-weight: 600;
  min-width: 68px;
  color: var(--text);
}

.spip-abtn {
  height: 22px;
  min-width: 24px;
  padding: 0 5px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface-3);
  color: var(--text);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 700;
  cursor: pointer;
}

.spip-abtn.is-danger {
  background: var(--danger-soft);
  border-color: var(--danger-border);
  color: var(--danger);
}

.spip-abtn.is-warn {
  background: var(--warning-soft);
  border-color: var(--warning-border);
  color: var(--warning);
}

.spip-ch input[type='range'] {
  flex: 1;
  min-width: 60px;
}

.spip-val {
  font-size: 10.5px;
  min-width: 34px;
  text-align: right;
  color: var(--text-muted);
}
</style>
