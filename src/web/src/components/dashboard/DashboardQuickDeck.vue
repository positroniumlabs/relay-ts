<script setup lang="ts">
import type { OverlayMediaEntry, SoundEntry, Streamer } from '@/src/api/types';
import RegieQueue from '@/src/components/RegieQueue.vue';

defineProps<{
  showBus: boolean;
  showQueueRack: boolean;
  isMobile: boolean;
  mobileQueueActive: boolean;
  queueOpen: boolean;
  queueCount: number;
  queueLoopBadge: string | null;
  activeSceneName: string | null;
  manualScreen: 'pause' | 'startup' | null;
  busy: string | null;
  busStreamers: Streamer[];
  soundboardPads: SoundEntry[];
  activeSoundboardIds: Set<string>;
  activeSoundboardCount: number;
  overlayMediaPads: OverlayMediaEntry[];
  activeOverlayMediaIds: Set<string>;
}>();

const emit = defineEmits<{
  (e: 'playStreamerNow', streamer: Streamer): void;
  (e: 'toggleManualScreen', kind: 'pause' | 'startup'): void;
  (e: 'triggerSoundboardPad', id: string): void;
  (e: 'stopAllSoundboard'): void;
  (e: 'triggerOverlayMediaPad', id: string): void;
  (e: 'update:queueOpen', open: boolean): void;
}>();
</script>

<template>
  <section v-show="showBus" class="bus-deck" aria-label="Quick-Bus und Soundboard">
    <div class="rack-label">
      <span>Quick-Bus &amp; Soundboard</span>
      <div class="wb-queue-rack-tools">
        <button
          v-if="soundboardPads.length > 0"
          type="button"
          class="hw-btn sm danger-action"
          :class="{ 'is-lit-warn': activeSoundboardCount > 0 }"
          :disabled="activeSoundboardCount === 0"
          title="Alle laufenden Soundboard-Sounds stoppen"
          @click="emit('stopAllSoundboard')"
        >
          SFX Stopp{{ activeSoundboardCount > 0 ? ` (${activeSoundboardCount})` : '' }}
        </button>
      </div>
    </div>
    <div class="bus-grid">
      <button
        v-for="(s, idx) in busStreamers"
        :key="s.id"
        type="button"
        class="bus-key"
        :class="{
          'active-pgm': s.status.active,
          'active-pvw': !s.status.active && s.status.online,
        }"
        :disabled="busy !== null"
        @click="emit('playStreamerNow', s)"
      >
        <span class="bus-k-idx mono">BUS 0{{ idx + 1 }} · {{ s.status.active ? 'PGM' : s.status.online ? 'LIVE' : 'OFF' }}</span>
        <span class="bus-k-name" :title="s.name">{{ s.name }}</span>
      </button>

      <button
        type="button"
        class="bus-key"
        :class="{ 'active-amber': manualScreen === 'pause' }"
        :disabled="busy !== null"
        @click="emit('toggleManualScreen', 'pause')"
      >
        <span class="bus-k-idx mono">SLATE 01</span>
        <span class="bus-k-name">Pausenscreen</span>
      </button>

      <button
        type="button"
        class="bus-key"
        :class="{ 'active-amber': manualScreen === 'startup' }"
        :disabled="busy !== null"
        @click="emit('toggleManualScreen', 'startup')"
      >
        <span class="bus-k-idx mono">SLATE 02</span>
        <span class="bus-k-name">Startbildschirm</span>
      </button>

      <RouterLink to="/overlays" class="bus-key">
        <span class="bus-k-idx mono">OVERLAY SZENE</span>
        <span class="bus-k-name">{{ activeSceneName || 'Studio öffnen →' }}</span>
      </RouterLink>

      <button
        v-for="(pad, idx) in soundboardPads"
        :key="pad.id"
        type="button"
        class="bus-key"
        :class="{ 'active-pvw': activeSoundboardIds.has(pad.id) }"
        @click="emit('triggerSoundboardPad', pad.id)"
      >
        <span class="bus-k-idx mono">SFX 0{{ idx + 1 }} · {{ pad.kind.toUpperCase() }}</span>
        <span class="bus-k-name" :title="pad.name">{{ pad.name }}</span>
      </button>

      <RouterLink v-if="soundboardPads.length === 0" to="/media?view=soundboard" class="bus-key">
        <span class="bus-k-idx mono">SOUNDBOARD</span>
        <span class="bus-k-name">Pads konfigurieren →</span>
      </RouterLink>

      <button
        v-for="(mediaItem, idx) in overlayMediaPads"
        :key="`om-${mediaItem.id}`"
        type="button"
        class="bus-key"
        :class="{ 'active-pvw': activeOverlayMediaIds.has(mediaItem.id) }"
        @click="emit('triggerOverlayMediaPad', mediaItem.id)"
      >
        <span class="bus-k-idx mono">GFX 0{{ idx + 1 }} · {{ mediaItem.mode === 'pinned' ? 'PIN' : 'ALERT' }}</span>
        <span class="bus-k-name" :title="mediaItem.name">{{ mediaItem.name }}</span>
      </button>
    </div>
  </section>

  <section
    v-show="showQueueRack"
    class="rack-section wb-queue-rack"
    aria-label="Regie-Queue Verwaltung"
  >
    <div class="rack-label">
      <span>Regie-Queue ({{ queueCount }} Einträge)</span>
      <div class="wb-queue-rack-tools">
        <span v-if="queueLoopBadge" class="tally-pill mono">{{ queueLoopBadge }}</span>
        <button type="button" class="hw-btn sm" @click="emit('update:queueOpen', !queueOpen)">
          {{ queueOpen ? 'Zuklappen ▲' : 'Queue bearbeiten ▼' }}
        </button>
      </div>
    </div>
    <div v-if="queueOpen || (isMobile && mobileQueueActive)" class="wb-queue-embed">
      <RegieQueue />
    </div>
  </section>
</template>

<style scoped>
.bus-deck {
  border: 1px solid var(--border);
  background: var(--surface-1);
  border-radius: 2px;
  padding: 8px 10px;
}
.bus-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  gap: 5px;
}
.bus-key {
  background: var(--surface-2);
  border: 1px solid var(--border-strong);
  border-radius: 2px;
  padding: 7px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: left;
  cursor: pointer;
  color: inherit;
  min-width: 0;
  scroll-margin-top: 96px;
}
.bus-key:hover:not(:disabled) {
  background: var(--surface-hover);
  text-decoration: none;
}
.bus-key.active-pgm {
  border-color: var(--danger);
  background: var(--danger-soft);
}
.bus-key.active-pvw {
  border-color: var(--success);
  background: var(--success-soft);
}
.bus-key.active-amber {
  border-color: var(--warning);
  background: var(--warning-soft);
}
.bus-k-idx {
  font-size: 10px;
  color: var(--text-dim);
}
.bus-k-name {
  font-family: var(--sans);
  font-size: 12px;
  font-weight: 600;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wb-queue-rack {
  border: 1px solid var(--border);
  background: var(--surface-1);
  border-radius: 2px;
}
.wb-queue-rack-tools {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.wb-queue-embed {
  margin-top: 8px;
}
.wb-queue-embed :deep(.card) {
  border: 0;
  padding: 0;
  background: transparent;
  box-shadow: none;
}
</style>
