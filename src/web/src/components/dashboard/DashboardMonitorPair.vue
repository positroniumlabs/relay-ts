<script setup lang="ts">
import type { StreamState, Streamer } from '@/src/api/types';
import LivePreview from '@/src/components/LivePreview.vue';
import { formatBitrate, formatFps } from '@/src/utils/format';

export interface PreviewTargetView {
  kind: 'queue' | 'streamer' | 'empty';
  tag: string;
  title: string;
  sub: string;
  queueIndex?: number;
  streamer?: Streamer;
}

defineProps<{
  visible: boolean;
  expanded: boolean;
  pvwTarget: PreviewTargetView;
  firstLiveStandby: Streamer | null;
  pgmTallyMode: 'pgm' | 'hold' | 'idle';
  pgmLabel: string;
  state: StreamState | null;
  sinkRunning: boolean;
  sinkBitrateKbps?: number | null;
  sinkFps?: number | null;
  busy: string | null;
}>();

const emit = defineEmits<{
  (e: 'cutToPvw'): void;
  (e: 'queueStreamer', streamer: Streamer): void;
  (e: 'loadFirstLiveInPvw'): void;
  (e: 'openQueue'): void;
  (e: 'openDiscovery'): void;
  (e: 'toggleExpanded'): void;
}>();
</script>

<template>
  <div
    v-show="visible"
    class="dual-monitors"
    :class="{ 'is-expanded': expanded }"
  >
    <!-- PVW · NEXT UP -->
    <section class="mon-box is-pvw" aria-label="Preview Monitor">
      <div class="mon-head">
        <span class="mon-tag pvw">PVW · VORSCHAU</span>
        <span class="mono">{{ pvwTarget.tag }}</span>
      </div>
      <div class="mon-pvw-body">
        <span class="mon-pvw-title">{{ pvwTarget.title }}</span>
        <span class="mon-pvw-sub">{{ pvwTarget.sub }}</span>
        <div class="mon-pvw-btns">
          <template v-if="pvwTarget.kind !== 'empty'">
            <button
              type="button"
              class="hw-btn sm pvw"
              :disabled="busy !== null"
              @click="emit('cutToPvw')"
            >
              ▶ Take On Air
            </button>
            <button
              v-if="pvwTarget.streamer"
              type="button"
              class="hw-btn sm"
              :disabled="busy !== null"
              @click="emit('queueStreamer', pvwTarget.streamer)"
            >
              + Next
            </button>
          </template>
          <template v-else>
            <button
              v-if="firstLiveStandby"
              type="button"
              class="hw-btn sm pvw"
              @click="emit('loadFirstLiveInPvw')"
            >
              {{ firstLiveStandby.name }} laden
            </button>
            <button type="button" class="hw-btn sm" @click="emit('openQueue')">
              Queue öffnen
            </button>
            <button type="button" class="hw-btn sm" @click="emit('openDiscovery')">
              Discovery
            </button>
          </template>
        </div>
      </div>
      <div class="mon-foot mono">
        <span>{{ pvwTarget.kind === 'empty' ? 'Bereit für Auswahl' : 'Bereit für Take' }}</span>
        <span>Prio Auto</span>
      </div>
    </section>

    <!-- PGM · ON AIR -->
    <section class="mon-box is-pgm-box" :class="`is-${pgmTallyMode}`" aria-label="Program Monitor">
      <div class="mon-head">
        <span class="mon-tag" :class="pgmTallyMode">
          {{ pgmTallyMode === 'pgm' ? 'PGM · ON AIR' : pgmTallyMode === 'hold' ? 'HOLD · SLATE' : 'PGM · OFF AIR' }}
        </span>
        <div style="display: inline-flex; align-items: center; gap: 6px">
          <span class="mono">
            {{ sinkRunning ? 'YouTube RTMP' : 'Sink bereit' }}
          </span>
          <button
            type="button"
            class="hw-btn sm"
            :title="expanded ? 'Normalansicht' : 'Monitorvorschau vergrößern'"
            @click="emit('toggleExpanded')"
          >
            {{ expanded ? '⤡' : '⤢' }}
          </button>
        </div>
      </div>
      <div class="mon-pgm-stage">
        <LivePreview :state="state" :sink-running="sinkRunning" :embedded="true" />
      </div>
      <div class="mon-foot mono">
        <span>{{ pgmLabel }}</span>
        <span>{{ sinkRunning ? `${formatBitrate(sinkBitrateKbps ?? null)} · ${formatFps(sinkFps ?? null)}` : 'Kein Ausgangssignal' }}</span>
      </div>
    </section>
  </div>
</template>

<style scoped>
.dual-monitors {
  display: grid;
  grid-template-columns: minmax(210px, 0.72fr) minmax(0, 1.48fr);
  gap: 8px;
}
.dual-monitors.is-expanded {
  grid-template-columns: minmax(0, 1fr);
}
@media (max-width: 1120px) {
  .dual-monitors {
    grid-template-columns: minmax(0, 1fr);
  }
}

.mon-box {
  position: relative;
  aspect-ratio: 16 / 9;
  min-height: 210px;
  background: var(--oled, #050608);
  border: 1px solid var(--border);
  border-radius: 2px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  overflow: hidden;
}
.mon-box.is-pgm-box {
  aspect-ratio: auto;
  min-height: clamp(270px, 34vh, 480px);
}
.dual-monitors.is-expanded .mon-box.is-pvw {
  aspect-ratio: auto;
  min-height: 0;
}
.dual-monitors.is-expanded .mon-box.is-pvw .mon-pvw-body {
  flex-direction: row;
  justify-content: space-between;
  text-align: left;
  padding: 8px 12px;
}
.dual-monitors.is-expanded .mon-box.is-pgm-box {
  min-height: clamp(360px, 54vh, 680px);
}
.mon-box.is-pvw {
  border: 2px solid var(--success);
}
.mon-box.is-pgm {
  border: 2px solid var(--danger);
  box-shadow: var(--glow-danger);
}
.mon-box.is-hold {
  border: 2px solid var(--warning);
  box-shadow: var(--glow-warning);
}

.mon-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 4px 8px;
  background: rgba(7, 8, 10, 0.78);
  border-bottom: 1px solid var(--border);
  font-size: 10px;
  color: var(--text-muted);
  z-index: 2;
}
.mon-tag {
  padding: 1px 6px;
  border-radius: 2px;
  font-family: var(--mono);
  font-size: 9.5px;
  font-weight: 800;
  letter-spacing: 0.08em;
}
.mon-tag.pvw { background: var(--success); color: #022116; }
.mon-tag.pgm { background: var(--danger); color: #fff; }
.mon-tag.hold { background: var(--warning); color: #1a1000; }
.mon-tag.idle { background: var(--surface-3); color: var(--text-muted); }

.mon-pvw-body {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 12px;
  text-align: center;
  background: radial-gradient(circle at 50% 40%, rgba(16, 185, 129, 0.1), transparent 70%);
}
.mon-pvw-title {
  font-family: var(--sans);
  font-size: 16px;
  font-weight: 700;
  color: var(--text-strong);
}
.mon-pvw-sub {
  font-size: 12px;
  color: var(--text-muted);
}
.mon-pvw-btns {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  margin-top: 6px;
}

.mon-pgm-stage {
  flex: 1;
  min-height: 0;
  display: flex;
}

.mon-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 3px 8px;
  background: rgba(7, 8, 10, 0.85);
  border-top: 1px solid var(--border);
  font-size: 10px;
  color: var(--text-muted);
}
</style>
