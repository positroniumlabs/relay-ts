<script setup lang="ts">
/**
 * F1 · DIRECTOR — Industrial Broadcast Workbench.
 *
 * Full-bleed 3-pane split console matching the approved prototype:
 *  - Left Pane (270px): Quellen & Zapper (Streamers TAKE / +Q + live Discovery hits)
 *  - Center Pane (1fr): Dual PVW / PGM Monitor Bus, Quick-Bus & Soundboard-Pads, Regie-Queue Rack
 *  - Right Pane (310px): Telemetry Pipeline (2x2 OLED), compact Earnings bar, Live Chat Monitor & Maint
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import type { DiscoveryHit, Streamer } from '@/src/api/types';
import DashboardAssistBar from '@/src/components/dashboard/DashboardAssistBar.vue';
import DashboardProgramBanner from '@/src/components/dashboard/DashboardProgramBanner.vue';
import DashboardReplayChatBar from '@/src/components/dashboard/DashboardReplayChatBar.vue';
import { useDashboardActions } from '@/src/composables/useDashboardActions';
import { findStandby, selectPreviewTarget } from '@/src/utils/dashboard-preview';
import AutoLiveControl from '@/src/components/AutoLiveControl.vue';
import ShutdownCountdownControl from '@/src/components/cockpit/ShutdownCountdownControl.vue';
import DashboardMonitorPair from '@/src/components/dashboard/DashboardMonitorPair.vue';
import MultiViewControls from '@/src/components/dashboard/MultiViewControls.vue';
import { multiview as multiviewApi } from '@/src/api/multiview';
import { errorMessage } from '@/src/api/client';
import { useToast } from '@/src/composables/useToast';
import DashboardQuickDeck from '@/src/components/dashboard/DashboardQuickDeck.vue';
import DashboardSourcesPane from '@/src/components/dashboard/DashboardSourcesPane.vue';
import DashboardTelemetryPane from '@/src/components/dashboard/DashboardTelemetryPane.vue';
import { useActions } from '@/src/composables/useActions';
import { useAutoLive } from '@/src/composables/useAutoLive';
import { useDiscoveryFeed } from '@/src/composables/useDiscoveryFeed';
import { useDiscoveryPanel } from '@/src/composables/useDiscoveryPanel';
import { useMediaQuery } from '@/src/composables/useMediaQuery';
import { useStore } from '@/src/composables/useStore';
import { formatUptime } from '@/src/utils/format';
import { sortStreamersByLive } from '@/src/utils/sort-streamers';

const { store, refreshStatus, refreshStreamers, refreshPlaylists } = useStore();
const { pushToast } = useToast();
const { busyId, isEnabled, actions, runAction } = useActions();
const { open: discoveryOpen, openDiscoveryPanel } = useDiscoveryPanel();
const discoveryFeed = useDiscoveryFeed();

const isMobile = useMediaQuery('(max-width: 720px)');
const mobileTab = ref<'sources' | 'monitor' | 'queue' | 'telem'>('monitor');
const selectedPvwId = ref<string | null>(null);
const queueOpen = ref(false);
const countdownControlRef = ref<InstanceType<typeof ShutdownCountdownControl> | null>(null);
const MONITOR_EXPANDED_KEY = 'relay.monitorExpanded';
const monitorExpanded = ref(false);
try {
  monitorExpanded.value = window.localStorage.getItem(MONITOR_EXPANDED_KEY) === '1';
} catch {
  /* ignore storage errors */
}
function toggleMonitorExpanded(): void {
  monitorExpanded.value = !monitorExpanded.value;
  try {
    window.localStorage.setItem(MONITOR_EXPANDED_KEY, monitorExpanded.value ? '1' : '0');
  } catch {
    /* ignore storage errors */
  }
}
const queueLoopMode = computed<'off' | 'all' | 'one'>(
  () => store.queue?.loop_mode ?? (store.queue?.loop ? 'all' : 'off'),
);
const queueLoopBadge = computed(() => {
  switch (queueLoopMode.value) {
    case 'all':
      return 'Loop: Alle';
    case 'one':
      return 'Loop: Eins';
    default:
      return null;
  }
});

const { isAssistMode, refreshAutoLive, refreshAutomationState } = useAutoLive();
const autoLiveNowMs = ref(Date.now());
let autoLiveTicker: ReturnType<typeof setInterval> | null = null;
onBeforeUnmount(() => {
  if (autoLiveTicker) clearInterval(autoLiveTicker);
  autoLiveTicker = null;
});

const status = computed(() => store.status);
const state = computed(() => status.value?.state ?? null);
const manualScreen = computed(() => status.value?.manual_screen ?? null);
const headerTimerRemaining = computed<number | null>(() => {
  const cd = status.value?.countdown;
  if (!cd?.active || !cd.target_at) return null;
  const targetMs = Date.parse(cd.target_at);
  if (Number.isFinite(targetMs)) {
    return Math.max(0, Math.ceil((targetMs - autoLiveNowMs.value) / 1000));
  }
  return cd.remaining_seconds ?? null;
});
const activeStreamer = computed<Streamer | null>(() => {
  const id = status.value?.active_streamer_id;
  if (!id) return null;
  return store.streamers.find((s) => s.id === id) ?? null;
});

const streamers = computed(() => sortStreamersByLive(store.streamers));
const liveStreamersCount = computed(
  () => streamers.value.filter((s) => s.status.online === true).length,
);

const discoveryLiveHits = computed<DiscoveryHit[]>(() => discoveryFeed.liveHits.value.slice(0, 6));

const pvwTarget = computed(() =>
  selectPreviewTarget(streamers.value, store.queue, selectedPvwId.value),
);
const pgmLabel = computed(() => {
  if (status.value?.active_streamer_name) return status.value.active_streamer_name;
  if (manualScreen.value === 'startup') return 'Startbildschirm';
  if (manualScreen.value === 'pause') return 'Pausenscreen';
  return 'Kein aktives Signal';
});

const pgmTallyMode = computed<'pgm' | 'hold' | 'idle'>(() => {
  if (state.value === 'paused' || store.playback?.paused || store.playback?.held) return 'hold';
  if (state.value === 'live' || state.value === 'reconnecting' || state.value === 'starting')
    return 'pgm';
  return 'idle';
});

const switchActionEnabled = computed(() => {
  const act = actions.value.find((a) => a.id === 'stream.switch');
  return act ? isEnabled(act) : false;
});

const firstLiveStandby = computed(() => findStandby(streamers.value));
async function assignMultiViewSlot(slotIndex: number, streamer: Streamer): Promise<void> {
  busy.value = `mv-slot-${slotIndex}`;
  try {
    await multiviewApi.assignSlot(slotIndex, streamer.id, streamer.name);
    pushToast(`${streamer.name} → MultiView-Slot ${slotIndex + 1}`, 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = null;
  }
}

const busStreamers = computed(() => streamers.value.slice(0, 2));
const {
  busy,
  run,
  playStreamerNow,
  queueStreamer,
  cutToPvw,
  restartSink,
  reloadYaml,
  toggleManualScreen,
  soundboardPads,
  activeSoundboardIds,
  activeSoundboardCount,
  overlayMediaPads,
  activeOverlayMediaIds,
  triggerOverlayMediaPad,
  triggerSoundboardPad,
  stopSoundboard,
} = useDashboardActions(pvwTarget, selectedPvwId);

function loadFirstLiveInPvw(): void {
  if (firstLiveStandby.value) selectedPvwId.value = firstLiveStandby.value.id;
}

onMounted(() => {
  autoLiveTicker = setInterval(() => {
    autoLiveNowMs.value = Date.now();
  }, 1000);
  void Promise.allSettled([
    refreshStatus(),
    refreshStreamers(),
    refreshPlaylists(),
    refreshAutoLive(true),
    refreshAutomationState(true),
  ]);
  discoveryFeed.start();
});
</script>

<template>
  <div
    class="page page-dashboard cockpit cockpit-v2 wb-director"
    :class="{ 'is-discovery-open': discoveryOpen }"
  >
    <h1 class="sr-only">Dashboard</h1>

    <!-- Mobile Pane Switcher -->
    <div class="wb-mob-tabs" role="tablist" aria-label="Director-Ansichten">
      <button
        type="button"
        role="tab"
        :aria-selected="mobileTab === 'monitor'"
        :class="{ active: mobileTab === 'monitor' }"
        @click="mobileTab = 'monitor'"
      >
        Monitor
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="mobileTab === 'sources'"
        :class="{ active: mobileTab === 'sources' }"
        @click="mobileTab = 'sources'"
      >
        Quellen ({{ liveStreamersCount }})
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="mobileTab === 'queue'"
        :class="{ active: mobileTab === 'queue' }"
        @click="mobileTab = 'queue'"
      >
        Queue ({{ store.queue?.entries.length ?? 0 }})
      </button>
      <button
        type="button"
        role="tab"
        :aria-selected="mobileTab === 'telem'"
        :class="{ active: mobileTab === 'telem' }"
        @click="mobileTab = 'telem'"
      >
        Telemetrie
      </button>
    </div>

    <!-- 3-Pane Industrial Broadcast Rack (.cockpit-grid preserved for E2E layout guard) -->
    <div class="ws-f1 cockpit-grid">
      <DashboardSourcesPane
        :active="mobileTab === 'sources'"
        :streamers="streamers"
        :live-streamers-count="liveStreamersCount"
        :selected-pvw-id="selectedPvwId"
        :is-assist-mode="isAssistMode"
        :busy="busy"
        :discovery-live-hits="discoveryLiveHits"
        :discovery-total-live="discoveryFeed.totalLive.value"
        :multiview="status?.multiview ?? null"
        @update:selected-pvw-id="selectedPvwId = $event"
        @play-streamer-now="playStreamerNow"
        @queue-streamer="queueStreamer($event, 'end')"
        @open-discovery="openDiscoveryPanel($event)"
        @queue-discovery="discoveryFeed.handleQueue($event, 'end')"
        @assign-slot="assignMultiViewSlot"
      />

      <!-- ==================== CENTER PANE: DIRECTOR MONITOR BUS ==================== -->
      <section
        class="pane dark mob-pane"
        :class="{ 'is-mob-active': mobileTab === 'monitor' || mobileTab === 'queue' }"
        aria-label="Director Monitor Bus"
      >
        <div class="pane-head">
          <span>Monitor Bus · PVW / PGM</span>
          <div class="wb-head-actions">
            <button
              type="button"
              class="hw-btn sm pvw"
              :disabled="busy !== null || pvwTarget.kind === 'empty'"
              @click="cutToPvw"
            >
              Cut → PVW
            </button>
            <button
              type="button"
              class="hw-btn sm"
              :disabled="!switchActionEnabled || busyId !== null"
              @click="runAction('stream.switch')"
            >
              Umschalten
            </button>
            <AutoLiveControl />
            <button
              type="button"
              class="hw-btn sm wb-timer-hdr-btn"
              :class="{
                'amber is-lit': headerTimerRemaining !== null && headerTimerRemaining > 60,
                pgm: headerTimerRemaining !== null && headerTimerRemaining <= 60,
              }"
              title="Timer-Modus / Abschalt-Countdown im Cockpit öffnen"
              @click="countdownControlRef?.toggleComposer()"
            >
              <span class="wb-timer-dot" aria-hidden="true"></span>
              <span class="mono">
                {{
                  headerTimerRemaining !== null
                    ? `TIMER · ${formatUptime(headerTimerRemaining)}`
                    : 'TIMER AUS'
                }}
              </span>
            </button>
            <span class="wb-head-sep" aria-hidden="true"></span>
            <button
              type="button"
              class="hw-btn sm"
              :class="{ 'is-active': monitorExpanded }"
              title="Monitorvorschau zwischen Normal und Großansicht umschalten"
              @click="toggleMonitorExpanded"
            >
              {{ monitorExpanded ? 'Normal' : 'Großansicht' }}
            </button>
            <button
              type="button"
              class="hw-btn sm danger-action"
              :disabled="busy !== null || !status?.sink.running"
              title="YouTube-Sink neu starten (erfordert Bestätigung)"
              @click="restartSink"
            >
              Sink neu
            </button>
          </div>
        </div>

        <div class="pane-scroll wb-stage-scroll">
          <DashboardProgramBanner
            :pgm-tally-mode="pgmTallyMode"
            :pgm-label="pgmLabel"
            :active-streamer="activeStreamer"
            :header-timer-remaining="headerTimerRemaining"
            :busy="busy"
            @toggle-manual-screen="toggleManualScreen"
          />
          <ShutdownCountdownControl ref="countdownControlRef" />

          <DashboardAssistBar :active-streamer="activeStreamer" :now-ms="autoLiveNowMs" />
          <DashboardReplayChatBar />

          <DashboardMonitorPair
            :visible="!isMobile || mobileTab === 'monitor'"
            :expanded="monitorExpanded"
            :pvw-target="pvwTarget"
            :first-live-standby="firstLiveStandby"
            :pgm-tally-mode="pgmTallyMode"
            :pgm-label="pgmLabel"
            :state="state"
            :sink-running="Boolean(status?.sink.running)"
            :sink-bitrate-kbps="status?.sink.bitrate_kbps"
            :sink-fps="status?.sink.fps"
            :busy="busy"
            @cut-to-pvw="cutToPvw"
            @queue-streamer="queueStreamer($event, 'next')"
            @load-first-live-in-pvw="loadFirstLiveInPvw"
            @open-queue="queueOpen = true"
            @open-discovery="openDiscoveryPanel()"
            @toggle-expanded="toggleMonitorExpanded"
          />

          <MultiViewControls
            v-if="!isMobile || mobileTab === 'monitor'"
            :streamers="streamers"
            :server-state="status?.multiview ?? null"
          />

          <DashboardQuickDeck
            :show-bus="!isMobile || mobileTab === 'monitor'"
            :show-queue-rack="!isMobile || mobileTab === 'queue' || mobileTab === 'monitor'"
            :is-mobile="isMobile"
            :mobile-queue-active="mobileTab === 'queue'"
            :queue-open="queueOpen"
            :queue-count="store.queue?.entries.length ?? 0"
            :queue-loop-badge="queueLoopBadge"
            :active-scene-name="status?.active_scene_name ?? null"
            :manual-screen="manualScreen"
            :busy="busy"
            :bus-streamers="busStreamers"
            :soundboard-pads="soundboardPads"
            :active-soundboard-ids="activeSoundboardIds"
            :active-soundboard-count="activeSoundboardCount"
            :overlay-media-pads="overlayMediaPads"
            :active-overlay-media-ids="activeOverlayMediaIds"
            @play-streamer-now="playStreamerNow"
            @toggle-manual-screen="toggleManualScreen"
            @trigger-soundboard-pad="triggerSoundboardPad"
            @stop-all-soundboard="stopSoundboard"
            @trigger-overlay-media-pad="triggerOverlayMediaPad"
            @update:queue-open="queueOpen = $event"
          />
        </div>
      </section>

      <DashboardTelemetryPane
        :active="mobileTab === 'telem'"
        :busy="busy"
        @run-action="run"
        @reload-yaml="reloadYaml"
      />
    </div>
  </div>
</template>

<style scoped src="../components/dashboard/dashboard.css"></style>
