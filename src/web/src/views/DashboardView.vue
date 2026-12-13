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
import { api, errorMessage } from '@/src/api/client';
import type { DiscoveryHit, QueueViewEntry, Streamer } from '@/src/api/types';
import AutoLiveControl from '@/src/components/AutoLiveControl.vue';
import ShutdownCountdownControl from '@/src/components/cockpit/ShutdownCountdownControl.vue';
import DashboardMonitorPair from '@/src/components/dashboard/DashboardMonitorPair.vue';
import DashboardQuickDeck from '@/src/components/dashboard/DashboardQuickDeck.vue';
import DashboardSourcesPane from '@/src/components/dashboard/DashboardSourcesPane.vue';
import DashboardTelemetryPane from '@/src/components/dashboard/DashboardTelemetryPane.vue';
import { useActions } from '@/src/composables/useActions';
import { useAutoLive } from '@/src/composables/useAutoLive';
import { confirmAction } from '@/src/composables/useConfirm';
import { useDiscoveryFeed } from '@/src/composables/useDiscoveryFeed';
import { useDiscoveryPanel } from '@/src/composables/useDiscoveryPanel';
import { useMediaQuery } from '@/src/composables/useMediaQuery';
import { runOptimistic } from '@/src/composables/useOptimistic';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { formatBitrate, formatFps, formatSeconds, formatUptime } from '@/src/utils/format';
import { sortStreamersByLive } from '@/src/utils/sort-streamers';

const {
  store,
  refreshStatus,
  refreshStreamers,
  refreshPlaylists,
  refreshPlayback,
  applyQueue,
} = useStore();
const { busyId, isEnabled, actions, runAction } = useActions();
const { open: discoveryOpen, openDiscoveryPanel } = useDiscoveryPanel();
const discoveryFeed = useDiscoveryFeed();
const { pushToast } = useToast();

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

const busy = ref<string | null>(null);
const {
  autoLiveActive,
  isAssistMode,
  assistFallbackLabel,
  autoLiveModeBadge,
  automationState,
  assistTransitioning,
  refreshAutoLive,
  refreshAutomationState,
  recheckAutoLive,
  clearAutoLiveCooldown,
  syncYouTubeMetadataNow,
  goLiveFromAssistHint,
} = useAutoLive();

const autoLiveNowMs = ref(Date.now());
let autoLiveTicker: ReturnType<typeof setInterval> | null = null;
onBeforeUnmount(() => {
  if (autoLiveTicker) clearInterval(autoLiveTicker);
  autoLiveTicker = null;
});

function liveRemainingSeconds(isoTime: string | null | undefined, fallbackSeconds: number): number {
  if (isoTime) {
    const targetMs = Date.parse(isoTime);
    if (Number.isFinite(targetMs)) {
      return Math.max(0, Math.ceil((targetMs - autoLiveNowMs.value) / 1000));
    }
  }
  return Math.max(0, fallbackSeconds);
}

const assistStreamerLabel = computed<string | null>(() => {
  const id =
    automationState.value?.assist_streamer_id ??
    (activeStreamer.value?.preferred ? activeStreamer.value.id : null);
  if (!id) return null;
  return store.streamers.find((s) => s.id === id)?.name ?? id;
});

const suppressedSummary = computed(() => {
  const list = automationState.value?.suppressed_streamers ?? [];
  if (list.length === 0) return null;
  const first = list[0]!;
  const rem = liveRemainingSeconds(first.until, first.remaining_seconds);
  return {
    count: list.length,
    name: first.streamer_name,
    remainingSeconds: rem,
  };
});

const windowClockText = computed(() => {
  const st = automationState.value;
  if (!st) return null;
  const iso = st.within_start_window ? st.window_closes_at : st.window_opens_at;
  if (!iso) return null;
  try {
    const time = new Intl.DateTimeFormat('de-DE', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
    return st.within_start_window ? `Fenster bis ${time}` : `Öffnet ${time}`;
  } catch {
    return null;
  }
});

const showStageAssistBar = computed<boolean>(() => {
  const st = automationState.value;
  return Boolean(
    isAssistMode.value ||
      autoLiveActive.value ||
      st?.assist_active ||
      st?.assist_fallback_active ||
      st?.assist_hint ||
      (st?.suppressed_streamers?.length ?? 0) > 0 ||
      (st && (st.pending_start_delays.length > 0 || st.pending_stop_timers.length > 0)),
  );
});

const status = computed(() => store.status);
const state = computed(() => status.value?.state ?? null);
const isPaused = computed(() => state.value === 'paused');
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
const replayChat = computed(() => (status.value?.replay_chat?.active ? status.value.replay_chat : null));
const replayChatBusy = ref(false);

async function adjustReplayChatOffset(deltaSeconds: number | 'reset'): Promise<void> {
  const rc = replayChat.value;
  if (!rc || replayChatBusy.value) return;
  const nextOffset = deltaSeconds === 'reset' ? 0 : rc.time_offset_seconds + deltaSeconds;
  replayChatBusy.value = true;
  try {
    await api.media.updateChatlog(rc.file, { time_offset_seconds: nextOffset });
    await refreshStatus();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    replayChatBusy.value = false;
  }
}

const activeStreamer = computed<Streamer | null>(() => {
  const id = status.value?.active_streamer_id;
  if (!id) return null;
  return store.streamers.find((s) => s.id === id) ?? null;
});

const streamers = computed(() => sortStreamersByLive(store.streamers));
const liveStreamersCount = computed(() => streamers.value.filter((s) => s.status.online === true).length);

const discoveryLiveHits = computed<DiscoveryHit[]>(() => discoveryFeed.liveHits.value.slice(0, 6));

const nextQueueEntry = computed<{ entry: QueueViewEntry; index: number } | null>(() => {
  const q = store.queue;
  if (!q || q.entries.length === 0) return null;
  if (q.playing && q.index !== null) {
    const nextIdx = q.index + 1;
    const entry = q.entries[nextIdx];
    return entry ? { entry, index: nextIdx } : null;
  }
  const first = q.entries[0];
  return first ? { entry: first, index: 0 } : null;
});

const pvwTarget = computed<{
  kind: 'queue' | 'streamer' | 'empty';
  title: string;
  sub: string;
  tag: string;
  queueIndex?: number;
  streamer?: Streamer;
}>(() => {
  if (selectedPvwId.value) {
    const picked = streamers.value.find((s) => s.id === selectedPvwId.value);
    if (picked) {
      return {
        kind: 'streamer',
        title: picked.name,
        sub: `@${picked.tiktok.replace(/^@/, '')} · ${picked.status.online ? 'LIVE READY' : 'OFFLINE'}`,
        tag: `STANDBY · PRIO ${picked.priority}`,
        streamer: picked,
      };
    }
  }
  const nextQ = nextQueueEntry.value;
  const firstStandby = streamers.value.find((s) => s.status.online && !s.status.active);
  const nextQStreamer =
    nextQ?.entry.kind === 'streamer'
      ? streamers.value.find((s) => s.id === nextQ.entry.channel)
      : undefined;
  const nextQConfirmedOffline = nextQStreamer ? nextQStreamer.status.online === false : false;
  if (nextQ && !(nextQConfirmedOffline && firstStandby)) {
    return {
      kind: 'queue',
      title: nextQ.entry.label,
      sub: `${nextQ.entry.kind.toUpperCase()} · Cue #${nextQ.index + 1}`,
      tag: `QUEUE #${nextQ.index + 1}`,
      queueIndex: nextQ.index,
    };
  }
  if (firstStandby) {
    return {
      kind: 'streamer',
      title: firstStandby.name,
      sub: `@${firstStandby.tiktok.replace(/^@/, '')} · LIVE`,
      tag: `STANDBY · PRIO ${firstStandby.priority}`,
      streamer: firstStandby,
    };
  }
  if (nextQ) {
    return {
      kind: 'queue',
      title: nextQ.entry.label,
      sub: `${nextQ.entry.kind.toUpperCase()} · Cue #${nextQ.index + 1}`,
      tag: `QUEUE #${nextQ.index + 1}`,
      queueIndex: nextQ.index,
    };
  }
  return {
    kind: 'empty',
    title: 'Keine Preview gewählt',
    sub: 'Quelle links wählen oder Cue in Queue legen',
    tag: 'STANDBY',
  };
});

const pgmLabel = computed(() => {
  if (status.value?.active_streamer_name) return status.value.active_streamer_name;
  if (manualScreen.value === 'startup') return 'Startbildschirm';
  if (manualScreen.value === 'pause') return 'Pausenscreen';
  return 'Kein aktives Signal';
});

const pgmTallyMode = computed<'pgm' | 'hold' | 'idle'>(() => {
  if (state.value === 'paused' || store.playback?.paused || store.playback?.held) return 'hold';
  if (state.value === 'live' || state.value === 'reconnecting' || state.value === 'starting') return 'pgm';
  return 'idle';
});

const switchActionEnabled = computed(() => {
  const act = actions.value.find((a) => a.id === 'stream.switch');
  return act ? isEnabled(act) : false;
});

const firstLiveStandby = computed<Streamer | null>(
  () => streamers.value.find((s) => s.status.online && !s.status.active) ?? null,
);
const busStreamers = computed(() => streamers.value.slice(0, 2));
const soundboardPads = computed(() => (store.soundboard?.sounds ?? []).slice(0, 3));
const activeSoundboardIds = computed(() => new Set((store.soundboard?.playing ?? []).map((p) => p.id)));
const activeSoundboardCount = computed(() => store.soundboard?.playing?.length ?? 0);
const overlayMediaPads = computed(() => (store.overlayMedia?.entries ?? []).slice(0, 4));
const activeOverlayMediaIds = computed(() => {
  const ids = new Set(store.overlayMedia?.active_pinned_ids ?? []);
  if (store.overlayMedia?.active_trigger?.id) ids.add(store.overlayMedia.active_trigger.id);
  return ids;
});

async function triggerOverlayMediaPad(id: string): Promise<void> {
  const entry = overlayMediaPads.value.find((e) => e.id === id);
  if (!entry) return;
  try {
    const res =
      entry.mode === 'pinned'
        ? entry.visible
          ? await api.overlayMedia.hide(entry.id)
          : await api.overlayMedia.show(entry.id)
        : await api.overlayMedia.trigger(entry.id);
    store.overlayMedia = res.state;
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}
/* ---------------------------------------------------------------- actions */

async function run(
  key: string,
  action: () => Promise<unknown>,
  successMessage?: string,
): Promise<unknown> {
  busy.value = key;
  try {
    const result = await action();
    if (result && typeof result === 'object' && 'queue' in result) {
      const q = (result as { queue?: Parameters<typeof applyQueue>[0] }).queue;
      if (q) applyQueue(q);
    }
    await Promise.allSettled([refreshStatus(), refreshStreamers(), refreshPlayback()]);
    if (successMessage) pushToast(successMessage, 'success');
    return result;
  } catch (error) {
    pushToast(errorMessage(error), 'error');
    await Promise.allSettled([refreshStatus(), refreshStreamers(), refreshPlayback()]);
    return undefined;
  } finally {
    busy.value = null;
  }
}

async function restartSink(): Promise<void> {
  if (status.value?.sink.running) {
    const ok = await confirmAction(
      'YouTube-Sink wirklich neu starten? Bei laufender Sendung entsteht ein kurzer Reconnect.',
      { title: 'Sink neu starten', confirmLabel: 'Neu starten', tone: 'danger' },
    );
    if (!ok) return;
  }
  await run('sink', () => api.system.restartSink(), 'YouTube-Sink wird neu gestartet.');
}

async function reloadYaml(): Promise<void> {
  await run('reload', () => api.system.reload(), 'Konfiguration neu geladen.');
}

function loadFirstLiveInPvw(): void {
  if (firstLiveStandby.value) {
    selectedPvwId.value = firstLiveStandby.value.id;
  }
}

async function toggleManualScreen(kind: 'pause' | 'startup'): Promise<void> {
  if (manualScreen.value === kind) {
    await run(`screen:${kind}:stop`, () => api.screens.stop(), 'Screen beendet.');
  } else {
    await run(
      `screen:${kind}:start`,
      () => api.screens.show(kind),
      kind === 'pause' ? 'Pausenscreen aktiv.' : 'Startbildschirm aktiv.',
    );
  }
}

async function playStreamerNow(streamer: Streamer): Promise<void> {
  busy.value = `switch:${streamer.id}`;
  try {
    await runOptimistic({
      patch: {
        state: 'starting',
        active_streamer_id: streamer.id,
        active_streamer_name: streamer.name,
      },
      mutation: async () => {
        const res = await api.playback.enqueue(streamer.id, 'now');
        applyQueue(res.queue);
        return res;
      },
      successMessage: `${streamer.name} wird gestartet.`,
    });
    await Promise.allSettled([refreshStreamers(), refreshPlayback()]);
  } finally {
    busy.value = null;
  }
}

async function queueStreamer(streamer: Streamer, mode: 'next' | 'end' = 'end'): Promise<void> {
  busy.value = `queue:${streamer.id}`;
  try {
    const result = await api.playback.enqueue(streamer.id, mode);
    applyQueue(result.queue);
    await refreshPlayback();
    pushToast(`„${streamer.name}“ zur Regie-Queue hinzugefügt.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busy.value = null;
  }
}

async function cutToPvw(): Promise<void> {
  const target = pvwTarget.value;
  if (target.kind === 'queue' && target.queueIndex !== undefined) {
    await run('cut', () => api.queue.play(target.queueIndex!), `Cut zu „${target.title}“.`);
    return;
  }
  if (target.kind === 'streamer' && target.streamer) {
    await playStreamerNow(target.streamer);
    selectedPvwId.value = null;
    return;
  }
  await run('next', () => api.playback.next(), 'Nächster Cue.');
}

async function triggerSoundboardPad(id: string): Promise<void> {
  try {
    if (activeSoundboardIds.value.has(id)) {
      await api.soundboard.stop('all');
    } else {
      await api.soundboard.play(id);
    }
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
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
      <button type="button" role="tab" :aria-selected="mobileTab === 'monitor'" :class="{ active: mobileTab === 'monitor' }" @click="mobileTab = 'monitor'">Monitor</button>
      <button type="button" role="tab" :aria-selected="mobileTab === 'sources'" :class="{ active: mobileTab === 'sources' }" @click="mobileTab = 'sources'">Quellen ({{ liveStreamersCount }})</button>
      <button type="button" role="tab" :aria-selected="mobileTab === 'queue'" :class="{ active: mobileTab === 'queue' }" @click="mobileTab = 'queue'">Queue ({{ store.queue?.entries.length ?? 0 }})</button>
      <button type="button" role="tab" :aria-selected="mobileTab === 'telem'" :class="{ active: mobileTab === 'telem' }" @click="mobileTab = 'telem'">Telemetrie</button>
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
        @update:selected-pvw-id="selectedPvwId = $event"
        @play-streamer-now="playStreamerNow"
        @queue-streamer="queueStreamer($event, 'end')"
        @open-discovery="openDiscoveryPanel($event)"
        @queue-discovery="discoveryFeed.handleQueue($event, 'end')"
      />

      <!-- ==================== CENTER PANE: DIRECTOR MONITOR BUS ==================== -->
      <section class="pane dark mob-pane" :class="{ 'is-mob-active': mobileTab === 'monitor' || mobileTab === 'queue' }" aria-label="Director Monitor Bus">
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
                'pgm': headerTimerRemaining !== null && headerTimerRemaining <= 60,
              }"
              title="Timer-Modus / Abschalt-Countdown im Cockpit öffnen"
              @click="countdownControlRef?.toggleComposer()"
            >
              <span class="wb-timer-dot" aria-hidden="true"></span>
              <span class="mono">
                {{ headerTimerRemaining !== null ? `TIMER · ${formatUptime(headerTimerRemaining)}` : 'TIMER AUS' }}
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
          <!-- Unmissverständliches ON AIR / OFF AIR Master-Banner -->
          <div class="wb-master-banner" :class="`is-${pgmTallyMode}`" role="status" aria-live="polite">
            <div class="wb-master-left">
              <span class="wb-master-pill mono" :class="`is-${pgmTallyMode}`">
                <span class="led" aria-hidden="true"></span>
                {{ pgmTallyMode === 'pgm' ? 'ON AIR' : pgmTallyMode === 'hold' ? 'HOLD · SLATE' : 'OFF AIR' }}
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
                  @click="toggleManualScreen('pause')"
                >
                  Pausenscreen
                </button>
                <button
                  type="button"
                  class="hw-btn sm"
                  :disabled="busy !== null"
                  @click="toggleManualScreen('startup')"
                >
                  Startbild
                </button>
              </template>
              <span v-else class="wb-master-metrics mono tabular">
                {{ formatUptime(status?.uptime_seconds) }} · {{ formatBitrate(status?.sink.bitrate_kbps) }} · {{ formatFps(status?.sink.fps) }}
              </span>
            </div>
          </div>

          <!-- Gesonderter Stream-Ende Timer-Modus direkt unter dem Master-Banner -->
          <ShutdownCountdownControl ref="countdownControlRef" />

          <!-- Assist- & AutoLive-Statusleiste im Cockpit -->
          <div
            v-if="showStageAssistBar"
            class="wb-assist-bar"
            :class="{
              'is-hint': Boolean(automationState?.assist_hint),
              'is-fallback': Boolean(automationState?.assist_fallback_active),
            }"
            role="status"
            aria-live="polite"
          >
            <div class="wb-assist-left">
              <span
                class="tally-pill mono"
                :class="automationState?.assist_hint || automationState?.assist_fallback_active ? 'is-warn' : 'is-assist'"
              >
                <span class="led" aria-hidden="true"></span>
                {{
                  automationState?.assist_fallback_active
                    ? 'ASSIST · FALLBACK'
                    : isAssistMode || automationState?.assist_active
                      ? 'ASSIST AKTIV'
                      : automationState?.pending_start_delays.length ||
                          automationState?.pending_stop_timers.length
                        ? 'AUTOLIVE TIMER'
                        : `AUTOLIVE · ${(automationState?.effective_mode ?? 'idle_only').toUpperCase()}`
                }}
              </span>
              <span class="wb-assist-copy">
                <template v-if="automationState?.assist_hint">
                  <strong>{{ automationState.assist_hint.broadcast_title }}:</strong>
                  {{ automationState.assist_hint.message }}
                </template>
                <template v-else-if="automationState?.pending_start_delays.length">
                  Start-Verzögerung: {{ automationState.pending_start_delays[0]?.streamer_name }} in
                  <strong class="mono tabular">{{
                    liveRemainingSeconds(
                      automationState.pending_start_delays[0]?.ready_at,
                      automationState.pending_start_delays[0]?.remaining_seconds ?? 0,
                    )
                  }} s</strong>
                </template>
                <template v-else-if="automationState?.pending_stop_timers.length">
                  Auto-Stop ({{ automationState.pending_stop_timers[0]?.mode === 'idle_only' ? 'Idle' : 'Cooldown' }}):
                  <strong class="mono tabular">{{
                    liveRemainingSeconds(
                      automationState.pending_stop_timers[0]?.execute_at,
                      automationState.pending_stop_timers[0]?.remaining_seconds ?? 0,
                    )
                  }} s</strong>
                </template>
                <template v-else-if="isAssistMode || automationState?.assist_active">
                  <strong>{{ assistStreamerLabel ? `Begleitet ${assistStreamerLabel}` : 'Standby für Eigen-Stream' }}</strong>
                  · Metadaten &amp; Thumbnail synchron, Start/Stop manuell
                  <template v-if="assistFallbackLabel"> · {{ assistFallbackLabel }}</template>
                </template>
                <template v-else-if="suppressedSummary">
                  Sperre aktiv: <strong>{{ suppressedSummary.name }}</strong>
                  ({{ formatUptime(suppressedSummary.remainingSeconds) }})
                  <template v-if="suppressedSummary.count > 1"> +{{ suppressedSummary.count - 1 }}</template>
                </template>
                <template v-else-if="automationState?.within_start_window === false">
                  Außerhalb Zeitfenster<template v-if="windowClockText"> · {{ windowClockText }}</template>
                </template>
                <template v-else>
                  Überwacht bevorzugte Streamer automatisch<template v-if="windowClockText"> · {{ windowClockText }}</template>
                </template>
              </span>
            </div>
            <div class="wb-assist-actions">
              <button
                v-if="automationState?.assist_hint"
                type="button"
                class="hw-btn sm pvw"
                :disabled="assistTransitioning"
                @click="goLiveFromAssistHint(automationState.assist_hint.broadcast_id)"
              >
                {{ assistTransitioning ? 'Schalte live…' : '▶ Jetzt live gehen' }}
              </button>
              <button
                v-if="suppressedSummary"
                type="button"
                class="hw-btn sm amber"
                title="5-Minuten-Nachstart-Sperre sofort aufheben"
                @click="clearAutoLiveCooldown()"
              >
                Sperre aufheben
              </button>
              <button
                v-if="status?.sink.running"
                type="button"
                class="hw-btn sm"
                title="Titel &amp; Beschreibung jetzt an YouTube pushen"
                @click="syncYouTubeMetadataNow(false)"
              >
                YT-Meta sync
              </button>
              <button
                type="button"
                class="hw-btn sm"
                title="Preferred-Streamer sofort prüfen &amp; übernehmen"
                @click="recheckAutoLive()"
              >
                Prüfen
              </button>
              <RouterLink to="/youtube?view=autolive" class="hw-btn sm">
                AutoLive →
              </RouterLink>
            </div>
          </div>

          <!-- Replay-Chat Sync-Leiste bei aktivem Video-Replay mit Chatlog -->
          <div
            v-if="replayChat"
            class="wb-assist-bar wb-replay-chat-bar"
            role="status"
            aria-live="polite"
          >
            <div class="wb-assist-left">
              <span class="tally-pill mono is-live">
                <span class="led" aria-hidden="true"></span>
                REPLAY-CHAT
              </span>
              <span class="wb-assist-copy">
                <strong class="mono">{{ replayChat.file }}</strong>
                <template v-if="replayChat.streamer_username"> · @{{ replayChat.streamer_username }}</template>
                <template v-if="replayChat.session_id != null"> · #{{ replayChat.session_id }}</template>
                · {{ replayChat.message_count }} Nachr.
                · Offset <strong class="mono">{{ replayChat.time_offset_seconds > 0 ? '+' : '' }}{{ replayChat.time_offset_seconds }}s</strong>
              </span>
            </div>
            <div class="wb-assist-actions">
              <button type="button" class="hw-btn sm mono" :disabled="replayChatBusy" @click="adjustReplayChatOffset(-5)">−5s</button>
              <button type="button" class="hw-btn sm mono" :disabled="replayChatBusy" @click="adjustReplayChatOffset(-1)">−1s</button>
              <button type="button" class="hw-btn sm mono" :disabled="replayChatBusy || replayChat.time_offset_seconds === 0" @click="adjustReplayChatOffset('reset')">0</button>
              <button type="button" class="hw-btn sm mono" :disabled="replayChatBusy" @click="adjustReplayChatOffset(1)">+1s</button>
              <button type="button" class="hw-btn sm mono" :disabled="replayChatBusy" @click="adjustReplayChatOffset(5)">+5s</button>
              <RouterLink to="/media" class="hw-btn sm">Mediathek →</RouterLink>
            </div>
          </div>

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
            @stop-all-soundboard="api.soundboard.stop('all')"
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

<style scoped>
.wb-director {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 0;
  overflow: hidden;
}

.ws-f1 {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: clamp(205px, 16.5vw, 270px) minmax(0, 1fr) clamp(230px, 18.5vw, 310px);
  grid-auto-rows: minmax(0, 1fr);
  align-items: stretch;
  gap: 1px;
  background: var(--border);
  overflow: hidden;
}

:deep(.pane) {
  background: var(--surface-1);
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
:deep(.pane.dark) {
  background: var(--bg);
}

:deep(.pane-head ){
  min-height: 34px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--border);
  padding: 5px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-muted);
  flex-shrink: 0;
}

:deep(.pane-scroll ){
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: thin;
}

.wb-stage-scroll {
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

:deep(.tally-pill) {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 7px;
  border-radius: 2px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid var(--border-strong);
  background: var(--surface-3);
  color: var(--text-muted);
}
:deep(.tally-pill .led) {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-dim);
}
:deep(.tally-pill.is-live) {
  border-color: var(--success-border);
  background: var(--success-soft);
  color: var(--success);
}
:deep(.tally-pill.is-live .led) {
  background: var(--success);
}
:deep(.tally-pill.is-assist) {
  border-color: rgba(59, 130, 246, 0.45);
  background: rgba(30, 58, 138, 0.25);
  color: #93c5fd;
}
:deep(.tally-pill.is-assist .led) {
  background: #3b82f6;
}

:deep(.rack-section ){
  border-bottom: 1px solid var(--border-subtle);
  padding: 10px 12px;
}
:deep(.rack-label ){
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 8px;
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: var(--text-muted);
}

/* Extracted source & row styles live in DashboardSourcesPane.vue */

:deep(.hw-input ){
  flex: 1;
  min-width: 0;
  height: 26px;
  padding: 0 7px;
  background: var(--oled, #07080a);
  border: 1px solid var(--border-strong);
  border-radius: 2px;
  color: var(--text);
  font-size: 11px;
}
:deep(.hw-input:focus ){
  outline: none;
  border-color: var(--accent);
}

/* Row list styles moved to DashboardSourcesPane.vue */

:deep(.pane-head),
:deep(.hw-btn),
:deep(.bus-key) {
  scroll-margin-top: 96px;
}

/* Hardware Buttons */
:deep(.hw-btn ){
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 9px;
  height: 28px;
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-top-color: var(--border-top);
  border-radius: var(--radius-control);
  color: var(--text);
  font-family: var(--sans);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--motion-fast), border-color var(--motion-fast), color var(--motion-fast);
}
:deep(.hw-btn:hover:not(:disabled) ){
  background: var(--surface-hover);
  color: var(--text-strong);
  text-decoration: none;
}
:deep(.hw-btn:disabled ){
  opacity: 0.45;
  cursor: not-allowed;
}
:deep(.hw-btn.sm ){
  height: 26px;
  padding: 0 8px;
  font-size: 11px;
}
:deep(.hw-btn.xs ){
  height: 22px;
  padding: 0 7px;
  font-size: 10.5px;
}
:deep(.hw-btn.full-w ){
  width: 100%;
}
:deep(.hw-btn.pvw ){
  border-color: var(--success-border);
  background: var(--success-soft);
  color: var(--success);
}
:deep(.hw-btn.pvw:hover:not(:disabled) ){
  background: var(--success);
  color: #022116;
}
:deep(.hw-btn.pgm ){
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger);
}
:deep(.hw-btn.danger-action ){
  border-color: var(--border-strong);
  background: var(--surface-3);
  color: var(--text);
}
:deep(.hw-btn.danger-action:hover:not(:disabled) ){
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger);
}
:deep(.hw-btn.danger-action.is-lit-warn ){
  border-color: var(--warning-border);
  background: var(--warning-soft);
  color: var(--warning);
}
:deep(.hw-btn.amber ){
  border-color: var(--warning-border);
  background: var(--warning-soft);
  color: var(--warning);
}
:deep(.hw-btn.amber.is-lit ){
  background: var(--warning);
  color: #1a1000;
}
:deep(.hw-btn.primary ){
  background: var(--accent);
  border-color: var(--accent-hover);
  color: var(--on-accent);
}
:deep(.hw-btn.is-active ){
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}

:deep(.hw-link-btn ){
  border: 0;
  background: transparent;
  color: var(--accent-text);
  font-size: 10px;
  font-weight: 700;
  cursor: pointer;
  padding: 0;
}

.wb-head-actions {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  align-items: center;
}
.wb-head-sep {
  width: 1px;
  height: 18px;
  background: var(--border-strong);
  margin: 0 4px;
}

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

/* Dual Monitors */
:deep(.hw-btn.is-loop-active ){
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-text);
}

.wb-assist-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 7px 10px;
  background: var(--surface-2);
  border: 1px solid rgba(59, 130, 246, 0.42);
  border-left: 3px solid #3b82f6;
  border-radius: var(--radius-control);
}

.wb-assist-bar.is-hint,
.wb-assist-bar.is-fallback {
  border-color: var(--warning-border);
  border-left-color: var(--warning);
}

.wb-assist-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 260px;
  flex-wrap: wrap;
}

.wb-assist-copy {
  font-size: 12px;
  color: var(--text-muted);
  min-width: 0;
}

.wb-assist-copy strong {
  color: var(--text-strong);
}

.wb-assist-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.tally-pill.is-warn {
  border-color: var(--warning-border);
  background: var(--warning-soft);
  color: var(--warning);
}
.tally-pill.is-warn .led {
  background: var(--warning);
}
.wb-timer-hdr-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.wb-timer-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-dim);
}
.wb-timer-hdr-btn.amber.is-lit .wb-timer-dot {
  background: #1a1000;
}
.wb-timer-hdr-btn.pgm .wb-timer-dot {
  background: #fff;
}
.tally-pill.is-pgm {
  border-color: var(--danger-border);
  background: var(--danger);
  color: #fff;
}
.tally-pill.is-pgm .led {
  background: #fff;
}

.wb-mob-tabs {
  display: none;
}

/* Responsive Breakpoints */
@media (max-width: 1220px) {
  .ws-f1 {
    grid-template-columns: clamp(205px, 21vw, 250px) minmax(0, 1fr) clamp(235px, 24vw, 280px);
  }
}

@media (max-width: 960px) {
  .wb-director {
    height: auto;
    overflow: visible;
  }
  .ws-f1 {
    grid-template-columns: minmax(210px, 34%) minmax(0, 1fr);
    grid-auto-rows: auto;
    align-items: start;
    overflow: visible;
  }
  :deep(.pane) {
    overflow: visible;
  }
  .ws-f1 > aside:last-child {
    grid-column: 1 / -1;
  }
  :deep(.pane-scroll ){
    overflow-y: visible;
  }
}

@media (max-width: 720px) {
  .wb-mob-tabs {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 3px;
    padding: 4px;
    background: var(--surface-2);
    border-bottom: 1px solid var(--border);
  }
  .wb-mob-tabs button {
    min-height: 36px;
    border: 1px solid var(--border);
    background: var(--surface-3);
    color: var(--text-muted);
    font-family: var(--mono);
    font-size: 10.5px;
    font-weight: 700;
    border-radius: 2px;
    cursor: pointer;
  }
  .wb-mob-tabs button.active {
    background: var(--accent);
    border-color: var(--accent-hover);
    color: var(--on-accent);
  }
  .ws-f1 {
    grid-template-columns: 1fr;
  }
  :deep(.mob-pane) {
    display: none;
  }
  :deep(.mob-pane.is-mob-active) {
    display: flex;
  }
  :deep(.hw-btn),
  :deep(.hw-btn.sm) {
    min-height: 36px;
  }
  .wb-head-actions .hw-btn {
    min-height: 36px;
  }
  :deep(.pane-head ){
    padding: 6px 8px;
  }
}
</style>
