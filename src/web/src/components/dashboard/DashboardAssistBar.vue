<script setup lang="ts">
import { computed } from 'vue';
import type { Streamer } from '@/src/api/types';
import { useAutoLive } from '@/src/composables/useAutoLive';
import { useStore } from '@/src/composables/useStore';
import { formatUptime } from '@/src/utils/format';

const props = defineProps<{ activeStreamer: Streamer | null; nowMs: number }>();
const { store } = useStore();
const status = computed(() => store.status);
const {
  autoLiveActive,
  isAssistMode,
  assistFallbackLabel,
  automationState,
  assistTransitioning,
  recheckAutoLive,
  clearAutoLiveCooldown,
  syncYouTubeMetadataNow,
  goLiveFromAssistHint,
} = useAutoLive();

function liveRemainingSeconds(isoTime: string | null | undefined, fallbackSeconds: number): number {
  if (isoTime) {
    const targetMs = Date.parse(isoTime);
    if (Number.isFinite(targetMs)) {
      return Math.max(0, Math.ceil((targetMs - props.nowMs) / 1000));
    }
  }
  return Math.max(0, fallbackSeconds);
}

const assistStreamerLabel = computed<string | null>(() => {
  const id =
    automationState.value?.assist_streamer_id ??
    (props.activeStreamer?.preferred ? props.activeStreamer.id : null);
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
</script>

<template>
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
        :class="
          automationState?.assist_hint || automationState?.assist_fallback_active
            ? 'is-warn'
            : 'is-assist'
        "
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
                : `AUTOLIVE · ${(automationState?.effective_mode ?? 'semi').toUpperCase()}`
        }}
      </span>
      <span class="wb-assist-copy">
        <template v-if="automationState?.assist_hint">
          <strong>{{ automationState.assist_hint.broadcast_title }}:</strong>
          {{ automationState.assist_hint.message }}
        </template>
        <template v-else-if="automationState?.pending_start_delays.length">
          Start-Verzögerung: {{ automationState.pending_start_delays[0]?.streamer_name }} in
          <strong class="mono tabular"
            >{{
              liveRemainingSeconds(
                automationState.pending_start_delays[0]?.ready_at,
                automationState.pending_start_delays[0]?.remaining_seconds ?? 0,
              )
            }}
            s</strong
          >
        </template>
        <template v-else-if="automationState?.pending_stop_timers.length">
          Auto-Stop ({{
            automationState.pending_stop_timers[0]?.mode === 'idle_only' ? 'Idle' : 'Cooldown'
          }}):
          <strong class="mono tabular"
            >{{
              liveRemainingSeconds(
                automationState.pending_stop_timers[0]?.execute_at,
                automationState.pending_stop_timers[0]?.remaining_seconds ?? 0,
              )
            }}
            s</strong
          >
        </template>
        <template v-else-if="isAssistMode || automationState?.assist_active">
          <strong>{{
            assistStreamerLabel ? `Begleitet ${assistStreamerLabel}` : 'Standby für Eigen-Stream'
          }}</strong>
          · Metadaten &amp; Thumbnail synchron, Start/Stop manuell
          <template v-if="assistFallbackLabel"> · {{ assistFallbackLabel }}</template>
        </template>
        <template v-else-if="suppressedSummary">
          Sperre aktiv: <strong>{{ suppressedSummary.name }}</strong> ({{
            formatUptime(suppressedSummary.remainingSeconds)
          }})
          <template v-if="suppressedSummary.count > 1">
            +{{ suppressedSummary.count - 1 }}</template
          >
        </template>
        <template v-else-if="automationState?.within_start_window === false">
          Außerhalb Zeitfenster<template v-if="windowClockText"> · {{ windowClockText }}</template>
        </template>
        <template v-else>
          Überwacht bevorzugte Streamer automatisch<template v-if="windowClockText">
            · {{ windowClockText }}</template
          >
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
      <RouterLink to="/youtube?view=autolive" class="hw-btn sm"> AutoLive → </RouterLink>
    </div>
  </div>
</template>
