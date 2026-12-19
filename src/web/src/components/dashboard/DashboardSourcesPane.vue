<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DiscoveryHit, Streamer } from '@/src/api/types';
import type { MultiViewState } from '@/src/api/types';
import { formatNumber } from '@/src/utils/format';

const props = defineProps<{
  active: boolean;
  streamers: Streamer[];
  liveStreamersCount: number;
  selectedPvwId: string | null;
  isAssistMode: boolean;
  busy: string | null;
  discoveryLiveHits: DiscoveryHit[];
  discoveryTotalLive: number;
  multiview?: MultiViewState | null;
}>();

const emit = defineEmits<{
  (e: 'update:selectedPvwId', id: string): void;
  (e: 'playStreamerNow', streamer: Streamer): void;
  (e: 'queueStreamer', streamer: Streamer): void;
  (e: 'openDiscovery', options?: { query?: string }): void;
  (e: 'queueDiscovery', hit: DiscoveryHit): void;
  (e: 'assignSlot', slotIndex: number, streamer: Streamer): void;
}>();

const multiviewSlotCount = computed(() => {
  const mv = props.multiview;
  if (!mv || mv.layout === 'single') return 0;
  return mv.layout === 'grid_4' ? Math.min(4, mv.maxSlots) : Math.min(2, mv.maxSlots);
});

const streamerFilter = ref<'live' | 'all'>('live');
const streamerSearch = ref('');

const filteredStreamers = computed(() => {
  const q = streamerSearch.value.trim().toLowerCase();
  const byFilter =
    streamerFilter.value === 'live' && props.liveStreamersCount > 0
      ? props.streamers.filter((s) => s.status.online === true || s.status.active)
      : props.streamers;
  if (!q) return byFilter;
  return byFilter.filter(
    (s) => s.name.toLowerCase().includes(q) || s.tiktok.toLowerCase().includes(q),
  );
});
</script>

<template>
  <aside class="pane mob-pane" :class="{ 'is-mob-active': active }" aria-label="Quellen und Zapper">
    <div class="pane-head">
      <span>Quellen &amp; Zapper</span>
      <span class="tally-pill mono tabular" :class="{ 'is-live': liveStreamersCount > 0 }">
        <span class="led" aria-hidden="true"></span>
        {{ liveStreamersCount }} Live
      </span>
    </div>

    <div class="pane-scroll">
      <section class="rack-section" aria-label="Konfigurierte Streamer">
        <div class="rack-label">
          <span>Konfigurierte Streamer</span>
          <span>Take / +Q</span>
        </div>

        <div class="wb-filter-bar">
          <label class="sr-only" for="wb-source-filter">Quelle filtern</label>
          <input
            id="wb-source-filter"
            v-model="streamerSearch"
            type="search"
            class="hw-input"
            placeholder="Quelle filtern…"
          />
          <button
            type="button"
            class="hw-btn sm"
            :class="{ 'is-active': streamerFilter === 'live' }"
            @click="streamerFilter = streamerFilter === 'live' ? 'all' : 'live'"
          >
            {{ streamerFilter === 'live' ? `Live (${liveStreamersCount})` : `Alle (${streamers.length})` }}
          </button>
        </div>

        <div class="wb-row-list">
          <div
            v-for="s in filteredStreamers"
            :key="s.id"
            class="hw-row"
            :class="{
              'on-air': s.status.active,
              'is-pvw': !s.status.active && selectedPvwId === s.id,
              'is-offline': s.status.online !== true && !s.status.active,
            }"
          >
            <button
              type="button"
              class="hw-row-select"
              :title="`${s.name} in PVW laden`"
              @click="emit('update:selectedPvwId', s.id)"
            >
              <span
                class="dot"
                :class="s.status.active ? 'live' : s.status.online ? 'pvw' : 'off'"
                aria-hidden="true"
              ></span>
              <span class="row-info">
                <span class="name" :title="s.name">{{ s.name }}</span>
                <span class="sub mono">
                  @{{ s.tiktok.replace(/^@/, '') }} · Prio {{ s.priority }}
                  <template v-if="s.preferred && isAssistMode"> · ★ Assist</template>
                  <template v-else-if="s.preferred"> · ★ Prio</template>
                </span>
              </span>
            </button>
            <div class="row-actions">
              <span v-if="s.status.active" class="hw-pgm-pill mono">PGM</span>
              <template v-else>
                <button
                  type="button"
                  class="hw-btn sm pvw"
                  :disabled="busy !== null || !s.enabled"
                  @click="emit('playStreamerNow', s)"
                >
                  TAKE
                </button>
                <button
                  type="button"
                  class="hw-btn sm"
                  :disabled="busy !== null"
                  @click="emit('queueStreamer', s)"
                >
                  + Q
                </button>
              </template>
              <template v-if="multiviewSlotCount > 0">
                <button
                  v-for="idx in multiviewSlotCount"
                  :key="idx"
                  type="button"
                  class="hw-btn sm"
                  :class="{ 'is-active': multiview?.slots[idx - 1]?.streamerId === s.id }"
                  :disabled="busy !== null || !s.enabled"
                  :title="`${s.name} in MultiView-Slot ${idx} legen`"
                  @click="emit('assignSlot', idx - 1, s)"
                >
                  S{{ idx }}
                </button>
              </template>
            </div>
          </div>
          <div v-if="filteredStreamers.length === 0" class="wb-empty-note mono">
            Keine passenden Quellen.
          </div>
        </div>
      </section>

      <section class="rack-section" aria-label="Discovery Zapper Live">
        <div class="rack-label">
          <span>Discovery Zapper (Live)</span>
          <button type="button" class="hw-link-btn" @click="emit('openDiscovery')">
            Alle ({{ discoveryTotalLive }}) →
          </button>
        </div>

        <div v-if="discoveryLiveHits.length > 0" class="wb-row-list">
          <div v-for="hit in discoveryLiveHits" :key="hit.handle" class="hw-row">
            <div class="hw-row-select">
              <span class="dot pvw" aria-hidden="true"></span>
              <div class="row-info">
                <span class="name">{{ hit.display_name || `@${hit.handle}` }}</span>
                <span class="sub mono">
                  @{{ hit.handle }}
                  <template v-if="hit.viewers != null"> · {{ formatNumber(hit.viewers) }} Z.</template>
                </span>
              </div>
            </div>
            <div class="row-actions">
              <button
                type="button"
                class="hw-btn sm"
                @click="emit('openDiscovery', { query: hit.handle })"
              >
                VORHÖREN
              </button>
              <button
                type="button"
                class="hw-btn sm"
                @click="emit('queueDiscovery', hit)"
              >
                + Q
              </button>
            </div>
          </div>
        </div>
        <button
          v-else
          type="button"
          class="hw-btn sm full-w"
          @click="emit('openDiscovery')"
        >
          Discovery-Zapper öffnen ({{ discoveryTotalLive }} Live) →
        </button>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.wb-filter-bar {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  gap: 5px;
  padding: 2px 0 6px;
  margin-bottom: 4px;
  background: var(--surface-1);
}

.wb-row-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.hw-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: 2px;
  transition: border-color 0.1s ease, background 0.1s ease;
}
.hw-row:hover {
  border-color: var(--border-strong);
}
.hw-row.on-air {
  border-color: var(--danger-border);
  background: var(--danger-soft);
}
.hw-row.is-pvw {
  border-color: var(--success-border);
  background: var(--success-soft);
}
.hw-row.is-offline {
  opacity: 0.62;
}

.hw-row-select {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  background: transparent;
  border: 0;
  padding: 0;
  text-align: left;
  color: inherit;
  cursor: pointer;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.dot.live { background: var(--danger); }
.dot.pvw { background: var(--success); }
.dot.off { background: var(--text-dim); }

.row-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.row-info .name {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.row-info .sub {
  font-size: 10.5px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 3px;
  align-items: center;
  max-width: 100%;
}

.hw-pgm-pill {
  padding: 2px 6px;
  font-size: 9.5px;
  font-weight: 800;
  border-radius: 2px;
  background: var(--danger);
  color: #fff;
}

.wb-empty-note {
  font-size: 10.5px;
  color: var(--text-dim);
  padding: 8px 4px;
}
</style>
