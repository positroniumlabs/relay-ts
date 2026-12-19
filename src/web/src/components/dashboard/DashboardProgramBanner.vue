<script setup lang="ts">
import { computed } from 'vue';
import type { Streamer } from '@/src/api/types';
import { useAutoLive } from '@/src/composables/useAutoLive';
import { useStore } from '@/src/composables/useStore';
import { formatBitrate, formatFps, formatUptime } from '@/src/utils/format';

defineProps<{
  pgmTallyMode: 'pgm' | 'hold' | 'idle';
  pgmLabel: string;
  activeStreamer: Streamer | null;
  headerTimerRemaining: number | null;
  busy: string | null;
}>();
const emit = defineEmits<{ toggleManualScreen: [kind: 'pause' | 'startup'] }>();
const { store } = useStore();
const status = computed(() => store.status);
const {
  autoLiveActive,
  isAssistMode,
  autoLiveModeBadge,
  automationState,
  assistTransitioning,
  goLiveFromAssistHint,
} = useAutoLive();
</script>

<template>
  <!-- Unmissverständliches ON AIR / OFF AIR Master-Banner -->
  <div class="wb-master-banner" :class="`is-${pgmTallyMode}`" role="status" aria-live="polite">
    <div class="wb-master-left">
      <span class="wb-master-pill mono" :class="`is-${pgmTallyMode}`">
        <span class="led" aria-hidden="true"></span>
        {{
          pgmTallyMode === 'pgm' ? 'ON AIR' : pgmTallyMode === 'hold' ? 'HOLD · SLATE' : 'OFF AIR'
        }}
      </span>
      <span class="wb-master-source" :title="pgmLabel">{{ pgmLabel }}</span>
      <span v-if="activeStreamer" class="wb-master-qual mono">{{ activeStreamer.quality }}</span>
      <span
        v-if="autoLiveActive"
        class="tally-pill mono"
        :class="isAssistMode ? 'is-assist' : 'is-live'"
        :title="isAssistMode ? 'AUTOLIVE Assist-Modus aktiv' : 'AUTOLIVE ist eingeschaltet'"
      >
        <span class="led" aria-hidden="true"></span>
        AUTOLIVE {{ autoLiveModeBadge }}
      </span>
      <span
        v-if="headerTimerRemaining !== null"
        class="tally-pill mono"
        :class="headerTimerRemaining <= 60 ? 'is-pgm' : 'is-warn'"
        title="Aktiver Stream-Ende-Timer"
      >
        <span class="led" aria-hidden="true"></span>
        TIMER · {{ formatUptime(headerTimerRemaining) }}
      </span>
    </div>
    <div class="wb-master-right">
      <button
        v-if="automationState?.assist_hint"
        type="button"
        class="hw-btn sm pvw"
        :disabled="assistTransitioning"
        :title="automationState.assist_hint.message"
        @click="goLiveFromAssistHint(automationState.assist_hint.broadcast_id)"
      >
        {{ assistTransitioning ? 'Schalte live…' : 'Assist: Jetzt live gehen' }}
      </button>
      <template v-if="pgmTallyMode === 'idle'">
        <button
          type="button"
          class="hw-btn sm amber"
          :disabled="busy !== null"
          @click="emit('toggleManualScreen', 'pause')"
        >
          Pausenscreen
        </button>
        <button
          type="button"
          class="hw-btn sm"
          :disabled="busy !== null"
          @click="emit('toggleManualScreen', 'startup')"
        >
          Startbild
        </button>
      </template>
      <span v-else class="wb-master-metrics mono tabular">
        {{ formatUptime(status?.uptime_seconds) }} ·
        {{ formatBitrate(status?.sink.bitrate_kbps) }} · {{ formatFps(status?.sink.fps) }}
      </span>
    </div>
  </div>
</template>

<style scoped>
/* Master ON AIR / OFF AIR Banner */
.wb-master-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 7px 10px;
  border-radius: var(--radius-control);
  background: var(--surface-2);
  border: 1px solid var(--border);
}
.wb-master-banner.is-pgm {
  border-color: var(--danger-border);
  background: linear-gradient(90deg, var(--tally-red-soft), var(--surface-2) 55%);
}
.wb-master-banner.is-hold {
  border-color: var(--warning-border);
  background: linear-gradient(90deg, var(--tally-amber-soft), var(--surface-2) 55%);
}
.wb-master-left,
.wb-master-right {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.wb-master-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  font-size: 10.5px;
  font-weight: 800;
  letter-spacing: 0.06em;
  background: var(--surface-3);
  color: var(--text-muted);
  border: 1px solid var(--border-strong);
}
.wb-master-pill .led {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-dim);
}
.wb-master-pill.is-pgm {
  background: var(--tally-red);
  border-color: var(--tally-red);
  color: #fff;
}
.wb-master-pill.is-pgm .led {
  background: #fff;
}
.wb-master-pill.is-hold {
  background: var(--tally-amber);
  border-color: var(--tally-amber);
  color: #1a1000;
}
.wb-master-pill.is-hold .led {
  background: #1a1000;
}
.wb-master-source {
  font-size: 13px;
  font-weight: 700;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.wb-master-qual {
  font-size: 10.5px;
  padding: 1px 6px;
  border-radius: var(--radius-pill);
  background: var(--surface-3);
  border: 1px solid var(--border);
  color: var(--text-muted);
}
.wb-master-metrics {
  font-size: 11px;
  color: var(--text-muted);
}

.tally-pill.is-pgm {
  border-color: var(--danger-border);
  background: var(--danger);
  color: #fff;
}
.tally-pill.is-pgm .led {
  background: #fff;
}
</style>
