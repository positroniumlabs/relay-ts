<script setup lang="ts">
import RegieChat from './RegieChat.vue';
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { ChatAnalyticsSnapshot, EarningsPeriod, EarningsSnapshot, TitlePreview } from '@/src/api/types';
import { useAutoLive } from '@/src/composables/useAutoLive';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { formatBitrate, formatFps, formatNumber } from '@/src/utils/format';

defineProps<{
  active: boolean;
  busy: string | null;
}>();

const emit = defineEmits<{
  (
    e: 'runAction',
    key: string,
    action: () => Promise<unknown>,
    successMessage?: string,
  ): void;
  (e: 'reloadYaml'): void;
}>();

const { store, refreshEarnings: syncEarnings } = useStore();
const {
  autoLiveActive,
  autoLivePartial,
  isAssistMode,
  assistFallbackLabel,
  autoLiveModeBadge,
  automationState,
  statusAutoLive,
  assistTransitioning,
  goLiveFromAssistHint,
} = useAutoLive();
const { pushToast } = useToast();

const status = computed(() => store.status);

const refreshingEarnings = ref(false);
const quick = reactive({ tiktok: '', youtube_key: '', name: '' });
const selectedPlaylist = ref('');

const EARNINGS_PERIODS: { value: EarningsPeriod; label: string }[] = [
  { value: 'today', label: 'HEUTE' },
  { value: '24h', label: '24H' },
  { value: '7d', label: '7T' },
  { value: '30d', label: '30T' },
  { value: 'all', label: 'ALL' },
];

const currentEarningsPeriod = computed(() => (store.earnings?.period as EarningsPeriod) ?? 'today');
function earningsStatusMessage(earnings: EarningsSnapshot | null | undefined): string {
  switch (earnings?.status) {
    case 'ok': return '';
    case 'error': return earnings.error || 'Einnahmen konnten nicht abgerufen werden.';
    case 'missing':
      return earnings.streamer_handle
        ? `Keine Daten für @${earnings.streamer_handle} in der Einnahmenquelle.`
        : 'Keine Daten für den aktiven Streamer in der Einnahmenquelle.';
    case 'inactive': return 'Kein aktiver TikTok-Streamer.';
    case 'disabled': return 'Der Einnahmen-Monitor ist deaktiviert.';
    case 'unconfigured': return 'Keine Einnahmenquelle konfiguriert.';
    case 'checking': return 'Einnahmen werden geladen…';
    default: return 'Der Einnahmenstatus ist nicht verfügbar.';
  }
}

const earningsNotice = computed(() => earningsStatusMessage(store.earnings));
const earningsAmountText = computed(() => {
  const val = store.earnings?.net;
  if (val == null || !Number.isFinite(val)) return '– €';
  const sym = store.earnings?.currency === 'USD' ? '$' : '€';
  return `${formatNumber(val, 2)} ${sym}`;
});
const earningsCoinsText = computed(() =>
  store.earnings?.coins != null ? `${formatNumber(store.earnings.coins)} Coins` : '– Coins',
);
const earningsGiftsText = computed(() =>
  store.earnings?.gifts != null ? `${formatNumber(store.earnings.gifts)} Gifts` : '– Gifts',
);

const previewUrl = ref(api.overlays.previewUrl(false));
const chatAnalytics = ref<ChatAnalyticsSnapshot | null>(null);
let previewTimer: number | null = null;
let lastPreviewEtag: string | null = null;
let previewObjectUrl: string | null = null;

async function refreshPreview(): Promise<void> {
  void api.chat
    .analytics()
    .then((data) => {
      chatAnalytics.value = data;
    })
    .catch(() => undefined);

  try {
    const res = await fetch(api.overlays.previewUrl(false), {
      headers: lastPreviewEtag ? { 'If-None-Match': lastPreviewEtag } : {},
    });
    if (res.status === 200) {
      const etag = res.headers.get('etag');
      if (etag) lastPreviewEtag = etag;
      const blob = await res.blob();
      const nextUrl = URL.createObjectURL(blob);
      if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = nextUrl;
      previewUrl.value = nextUrl;
    }
  } catch {
    /* keep existing preview */
  }
}

function onVisibilityChange(): void {
  if (document.hidden) {
    if (previewTimer !== null) {
      window.clearInterval(previewTimer);
      previewTimer = null;
    }
  } else {
    void refreshPreview();
    if (previewTimer === null) {
      previewTimer = window.setInterval(() => void refreshPreview(), 5000);
    }
  }
}

const chatTest = reactive({ username: 'Regie', text: '' });
const sendingChat = ref(false);
const chatFeedback = ref<{ kind: 'ok' | 'err'; text: string } | null>(null);
let chatFeedbackTimer: number | null = null;
const titlePreview = ref<TitlePreview | null>(null);

function setChatFeedback(kind: 'ok' | 'err', text: string): void {
  chatFeedback.value = { kind, text };
  if (chatFeedbackTimer !== null) window.clearTimeout(chatFeedbackTimer);
  chatFeedbackTimer = window.setTimeout(() => {
    chatFeedback.value = null;
    chatFeedbackTimer = null;
  }, 4000);
}

async function sendChatTest(): Promise<void> {
  if (!chatTest.text.trim()) return;
  sendingChat.value = true;
  try {
    await api.chat.test(chatTest.username.trim() || 'Regie', chatTest.text.trim());
    chatTest.text = '';
    void refreshPreview();
    setChatFeedback('ok', 'Gesendet ans Overlay');
    pushToast('Regie-Nachricht ans Overlay gesendet.', 'success');
  } catch (error) {
    const msg = errorMessage(error);
    setChatFeedback('err', msg);
    pushToast(msg, 'error');
  } finally {
    sendingChat.value = false;
  }
}

async function loadTitle(id: string | null | undefined): Promise<void> {
  if (!id) {
    titlePreview.value = null;
    return;
  }
  try {
    titlePreview.value = await api.streamers.title(id);
  } catch {
    titlePreview.value = null;
  }
}

async function copyTitle(): Promise<void> {
  if (!titlePreview.value?.title) return;
  try {
    await navigator.clipboard.writeText(titlePreview.value.title);
    pushToast('YouTube-Titel kopiert.', 'success');
  } catch {
    pushToast('Kopieren nicht möglich.', 'error');
  }
}

watch(
  () => status.value?.active_streamer_id,
  (id) => void loadTitle(id),
  { immediate: true },
);

async function refreshEarnings(): Promise<void> {
  refreshingEarnings.value = true;
  try {
    const { earnings } = await api.earnings.refresh();
    await syncEarnings();
    const message = earningsStatusMessage(earnings);
    if (message) pushToast(message, earnings?.status === 'error' ? 'error' : 'info');
    else pushToast('Einnahmen aktualisiert.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    refreshingEarnings.value = false;
  }
}

async function changeEarningsPeriod(period: EarningsPeriod): Promise<void> {
  refreshingEarnings.value = true;
  try {
    await api.earnings.setPeriod(period);
    await syncEarnings();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    refreshingEarnings.value = false;
  }
}

function submitQuickStart(): void {
  if (!quick.tiktok.trim() || !quick.youtube_key.trim()) {
    pushToast('Bitte TikTok-Handle und YouTube-Stream-Key angeben.', 'error');
    return;
  }
  const payload = {
    tiktok: quick.tiktok.trim(),
    youtube_key: quick.youtube_key.trim(),
    ...(quick.name.trim() ? { name: quick.name.trim() } : {}),
  };
  const displayName = quick.name.trim() || quick.tiktok.trim();
  emit(
    'runAction',
    'quickstart',
    async () => {
      const result = await api.quickstart(payload);
      quick.tiktok = '';
      quick.youtube_key = '';
      quick.name = '';
      return result;
    },
    `${displayName} wird gestartet.`,
  );
}

function playSelectedPlaylist(): void {
  const id = selectedPlaylist.value;
  if (!id) return;
  const playlist = store.playlists.find((entry) => entry.id === id);
  emit(
    'runAction',
    'playlist',
    () => api.playback.queueFromPlaylist(id, 'replace', true),
    playlist ? `Playlist „${playlist.name}“ wird abgespielt.` : 'Playlist wird abgespielt.',
  );
}

watch(
  () => store.playlists,
  (playlists) => {
    if (!selectedPlaylist.value && playlists.length > 0) {
      selectedPlaylist.value = playlists[0]?.id ?? '';
    }
  },
  { immediate: true },
);

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange);
  if (!document.hidden) {
    void refreshPreview();
    previewTimer = window.setInterval(() => void refreshPreview(), 5000);
  }
});

onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibilityChange);
  if (previewTimer !== null) window.clearInterval(previewTimer);
  if (chatFeedbackTimer !== null) window.clearTimeout(chatFeedbackTimer);
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
});
</script>

<template>
  <aside
    class="pane mob-pane"
    :class="{ 'is-mob-active': active }"
    aria-label="Telemetrie und Live Chat"
  >
    <div class="pane-head">
      <span>System-Health &amp; Regie</span>
      <span
        class="tally-pill mono tabular"
        :class="{ 'is-warn': (status?.watchdog.stall_count ?? 0) > 0 }"
      >
        {{ status?.watchdog.stall_count ?? 0 }} Stalls
      </span>
    </div>

    <div class="pane-scroll">
      <!-- 1. Signal Pipeline 2x2 (Core Health, immer im Fokus) -->
      <section class="rack-section" aria-label="Signal Pipeline">
        <div class="rack-label">
          <span>Signal-Pipeline</span>
          <span class="mono">CFR · 2s IDR</span>
        </div>
        <div class="telem-grid">
          <div class="telem-cell">
            <span class="t-k">
              <span class="t-dot" :class="status?.source.connected ? 'is-ok' : 'is-off'" aria-hidden="true"></span>
              Ingest Source
            </span>
            <span class="t-v mono tabular" :class="status?.source.connected ? 'is-active' : 'is-muted'">
              {{ status?.source.connected ? formatBitrate(status.source.bitrate_kbps) : 'Offline' }}
            </span>
            <span class="t-s mono tabular">Rec: {{ status?.source.reconnects ?? 0 }} · yt-dlp</span>
          </div>
          <div class="telem-cell">
            <span class="t-k">
              <span class="t-dot" :class="(status?.relay.buffer_seconds ?? 0) > 0 ? 'is-info' : 'is-off'" aria-hidden="true"></span>
              Delay Buffer
            </span>
            <span class="t-v mono tabular" :class="(status?.relay.buffer_seconds ?? 0) > 0 ? 'accent' : ''">
              {{ (status?.relay.buffer_seconds ?? 0).toFixed(1) }} s
            </span>
            <span class="t-s mono tabular">
              {{ status?.relay.catching_up ? `Catchup ${status.relay.pacing_multiplier ?? 1.01}×` : `Ziel ${status?.relay.delay_seconds ?? 0}s` }}
            </span>
          </div>
          <div class="telem-cell">
            <span class="t-k">
              <span class="t-dot" :class="status?.sink.running ? 'is-ok' : 'is-off'" aria-hidden="true"></span>
              YouTube Sink
            </span>
            <span class="t-v mono tabular" :class="status?.sink.running ? 'is-active' : 'is-muted'">
              {{ status?.sink.running ? formatBitrate(status.sink.bitrate_kbps) : 'Aus' }}
            </span>
            <span class="t-s mono tabular">{{ formatFps(status?.sink.fps) }} · Speed {{ status?.sink.speed ?? '–' }}</span>
          </div>
          <div class="telem-cell">
            <span class="t-k">
              <span
                class="t-dot"
                :class="(status?.sink.dts_errors ?? 0) > 0 || (status?.watchdog.stall_count ?? 0) > 0 || status?.sink.silence_active ? 'is-warn' : 'is-ok'"
                aria-hidden="true"
              ></span>
              Dropped / DTS
            </span>
            <span
              class="t-v mono tabular"
              :class="(status?.sink.dts_errors ?? 0) > 0 || (status?.watchdog.stall_count ?? 0) > 0 ? 'warn' : 'is-active'"
            >
              {{ status?.sink.dropped_frames ?? 0 }} / {{ status?.sink.dts_errors ?? 0 }}
            </span>
            <span class="t-s mono">
              {{ status?.sink.silence_active ? 'Stille-Warnung' : 'Signal OK' }}
            </span>
          </div>
        </div>
      </section>

      <!-- 1b. AutoLive & Assist Status (sichtbar wenn aktiv/teilweise aktiv) -->
      <section
        v-if="autoLiveActive || autoLivePartial || isAssistMode"
        class="rack-section"
        aria-label="AutoLive und Assist"
      >
        <div class="rack-label">
          <span>AutoLive &amp; Assist</span>
          <span
            class="tally-pill mono"
            :class="isAssistMode ? 'is-assist' : autoLiveActive ? 'is-live' : 'is-warn'"
          >
            {{ autoLiveModeBadge }}
          </span>
        </div>
        <div class="oled wb-assist-oled">
          <div class="wb-assist-oled-row">
            <span class="t-k">
              <span
                class="t-dot"
                :class="
                  automationState?.assist_hint || automationState?.assist_fallback_active
                    ? 'is-warn'
                    : isAssistMode
                      ? 'is-info'
                      : 'is-ok'
                "
                aria-hidden="true"
              ></span>
              {{
                isAssistMode
                  ? automationState?.assist_streamer_id
                    ? `Begleitet ${automationState.assist_streamer_id}`
                    : 'Assist-Standby'
                  : autoLiveActive
                    ? `AutoLive (${autoLiveModeBadge})`
                    : 'Teilweise aktiv'
              }}
            </span>
            <RouterLink to="/youtube?view=autolive" class="hw-link-btn">Konfig →</RouterLink>
          </div>
          <span v-if="assistFallbackLabel" class="t-s mono">{{ assistFallbackLabel }}</span>
          <span
            v-if="statusAutoLive?.disconnect_grace_remaining_seconds !== null && statusAutoLive?.disconnect_grace_remaining_seconds !== undefined"
            class="t-s mono warn"
          >
            Abbruch-Kulanz: {{ statusAutoLive.disconnect_grace_remaining_seconds }} s → Idle
          </span>
          <span v-if="autoLiveActive && statusAutoLive && !statusAutoLive.monitor_usable" class="t-s mono warn">
            Online-Monitor nicht bereit ({{ statusAutoLive.monitor_provider }})
          </span>
          <span v-if="automationState?.last_transition" class="t-s mono">
            Letzte: {{ automationState.last_transition.kind }}
            <template v-if="automationState.last_transition.attempts > 1">
              ({{ automationState.last_transition.attempts }}×)
            </template>
          </span>
          <span v-else-if="automationState?.history[0]" class="t-s mono">
            {{ automationState.history[0].message }}
          </span>
          <button
            v-if="automationState?.assist_hint"
            type="button"
            class="hw-btn sm pvw wb-assist-golive"
            :disabled="assistTransitioning"
            @click="goLiveFromAssistHint(automationState.assist_hint.broadcast_id)"
          >
            {{ assistTransitioning ? 'Schalte live…' : '▶ Jetzt live gehen' }}
          </button>
        </div>
      </section>

      <RegieChat />

      <!-- 2. Live Chat & Overlay-Einblendung -->
      <section class="rack-section" aria-label="Live Chat und Overlay-Nachricht">
        <div class="rack-label">
          <span>Live Chat &amp; Overlay</span>
          <span class="mono">{{ status?.chat.enabled ? 'Canvas Ein' : 'Aus' }}</span>
        </div>

        <div class="oled wb-chat-status mono tabular">
          <span>{{ status?.chat.viewers != null ? `${formatNumber(status.chat.viewers)} Zuschauer` : '– Zuschauer' }}</span>
          <span>{{ chatAnalytics?.total_messages ?? status?.chat.messages ?? 0 }} Nachr.</span>
        </div>

        <form class="wb-chat-form" @submit.prevent="sendChatTest">
          <div class="wb-chat-send">
            <label class="sr-only" for="dash-chat-text">Nachricht ins Overlay senden</label>
            <input
              id="dash-chat-text"
              v-model="chatTest.text"
              type="text"
              class="hw-input"
              maxlength="300"
              placeholder="Regie-Nachricht ins Overlay…"
            />
            <button
              type="submit"
              class="hw-btn sm primary"
              :disabled="sendingChat || !chatTest.text.trim()"
            >
              {{ sendingChat ? '…' : 'Senden' }}
            </button>
          </div>
          <div class="wb-chat-meta">
            <span
              v-if="chatFeedback"
              class="wb-chat-feedback"
              :class="`is-${chatFeedback.kind}`"
              role="status"
            >
              {{ chatFeedback.kind === 'ok' ? '✓' : '!' }} {{ chatFeedback.text }}
            </span>
            <span v-else class="wb-chat-hint">Direkt ins Overlay (Canvas)</span>
            <span class="wb-chat-count mono tabular">{{ chatTest.text.length }}/300</span>
          </div>
        </form>

        <div v-if="titlePreview" class="wb-title-row">
          <input
            aria-label="YouTube-Titel"
            class="hw-input"
            :value="titlePreview.title"
            type="text"
            readonly
          />
          <button type="button" class="hw-btn sm" @click="copyTitle">Kopieren</button>
        </div>

        <details class="wb-drawer">
          <summary class="wb-drawer-sum">
            <span>Overlay-Vorschau</span>
            <span class="wb-drawer-badge mono">Canvas Live</span>
          </summary>
          <div class="wb-drawer-body">
            <div class="wb-overlay-thumb">
              <img :src="previewUrl" alt="Chat-Overlay-Vorschau" />
            </div>
          </div>
        </details>
      </section>

      <!-- 3. Sekundäre Module (einklappbar) -->
      <section class="rack-section" aria-label="Einnahmen">
        <details class="wb-drawer">
          <summary class="wb-drawer-sum">
            <span>Einnahmen</span>
            <span class="wb-drawer-badge mono tabular">{{ earningsAmountText }} · {{ currentEarningsPeriod.toUpperCase() }}</span>
          </summary>
          <div class="wb-drawer-body">
            <div class="wb-period-row">
              <button
                v-for="p in EARNINGS_PERIODS"
                :key="p.value"
                type="button"
                class="hw-btn xs"
                :class="{ 'is-active': currentEarningsPeriod === p.value }"
                :disabled="refreshingEarnings"
                @click="changeEarningsPeriod(p.value)"
              >
                {{ p.label }}
              </button>
              <button
                type="button"
                class="hw-btn xs"
                :disabled="refreshingEarnings"
                title="Einnahmen aktualisieren"
                @click="refreshEarnings"
              >
                {{ refreshingEarnings ? '…' : '↻' }}
              </button>
            </div>
            <p v-if="earningsNotice" class="muted small" role="status">{{ earningsNotice }}</p>
            <div class="oled wb-earnings-oled">
              <span class="wb-earn-val mono tabular">{{ earningsAmountText }}</span>
              <span class="wb-earn-sub mono tabular">{{ earningsCoinsText }} · {{ earningsGiftsText }}</span>
            </div>
          </div>
        </details>
      </section>

      <section class="rack-section" aria-label="Schnellstart, Playlist und Systemwartung">
        <details class="wb-drawer">
          <summary class="wb-drawer-sum">
            <span>Schnellstart &amp; Playlist</span>
          </summary>
          <div class="wb-drawer-body">
            <form class="wb-quick-form" @submit.prevent="submitQuickStart">
              <input v-model="quick.tiktok" type="text" class="hw-input mono" placeholder="@username" autocomplete="off" aria-label="TikTok Handle" />
              <input v-model="quick.youtube_key" type="password" class="hw-input mono" placeholder="YouTube Stream-Key" autocomplete="new-password" aria-label="YouTube Stream-Key" />
              <button type="submit" class="hw-btn sm primary" :disabled="busy === 'quickstart'">Jetzt starten</button>
            </form>
            <div v-if="store.playlists.length > 0" class="wb-quick-pl">
              <select v-model="selectedPlaylist" class="hw-input" aria-label="Playlist auswählen">
                <option v-for="pl in store.playlists" :key="pl.id" :value="pl.id">
                  {{ pl.name }} ({{ pl.channels.length }})
                </option>
              </select>
              <button type="button" class="hw-btn sm" :disabled="busy === 'playlist' || !selectedPlaylist" @click="playSelectedPlaylist">
                Playlist abspielen
              </button>
            </div>
          </div>
        </details>

        <details class="wb-drawer wb-drawer-mt">
          <summary class="wb-drawer-sum">
            <span>System &amp; Wartung</span>
          </summary>
          <div class="wb-drawer-body">
            <div class="wb-maint-row">
              <button type="button" class="hw-btn sm" :disabled="busy !== null" @click="emit('reloadYaml')">
                YAML neu laden
              </button>
              <RouterLink to="/settings" class="hw-btn sm">Einstellungen →</RouterLink>
            </div>
          </div>
        </details>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.telem-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(115px, 1fr));
  gap: 6px;
}
.telem-cell {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  padding: 7px 9px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.t-k {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--sans);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.t-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--text-dim);
}
.t-dot.is-ok { background: var(--accent); }
.t-dot.is-info { background: var(--accent-hover); }
.t-dot.is-warn { background: var(--warning); }
.t-dot.is-off { background: var(--text-dim); }

.t-v {
  font-size: 15px;
  font-weight: 800;
  color: var(--text-strong);
}
.t-v.is-muted { color: var(--text-dim); font-weight: 600; }
.t-v.warn { color: var(--warning); }
.t-v.accent { color: var(--accent-text); }
.t-s {
  font-size: 10.5px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.tally-pill.is-warn {
  border-color: var(--warning-border);
  background: var(--warning-soft);
  color: var(--warning);
}

.oled {
  background: var(--oled, #060709);
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  padding: 7px 9px;
}

.wb-period-row {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 6px;
}

.wb-earnings-oled {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}

.wb-assist-oled {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.wb-assist-oled-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.wb-assist-golive {
  margin-top: 2px;
  width: 100%;
}

.tally-pill.is-assist {
  border-color: rgba(59, 130, 246, 0.45);
  background: rgba(30, 58, 138, 0.25);
  color: #93c5fd;
}

.tally-pill.is-live {
  border-color: var(--success-border);
  background: var(--success-soft);
  color: var(--success);
}
.wb-earn-val {
  font-size: 16px;
  font-weight: 800;
  color: var(--text-strong);
}
.wb-earn-sub {
  font-size: 10.5px;
  color: var(--text-dim);
  white-space: nowrap;
}

.wb-chat-status {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--text);
  margin-bottom: 7px;
}

.wb-chat-form {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 7px;
}
.wb-chat-send,
.wb-title-row {
  display: flex;
  gap: 5px;
}
.wb-title-row {
  margin-bottom: 8px;
}
.wb-chat-meta {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  font-size: 10.5px;
}
.wb-chat-hint {
  color: var(--text-dim);
}
.wb-chat-count {
  color: var(--text-dim);
  flex-shrink: 0;
}
.wb-chat-feedback {
  font-weight: 600;
}
.wb-chat-feedback.is-ok {
  color: var(--success);
}
.wb-chat-feedback.is-err {
  color: var(--danger);
}

.wb-overlay-thumb {
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  background: #000;
  overflow: hidden;
  aspect-ratio: 16 / 9;
}
.wb-overlay-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.wb-drawer {
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  background: var(--surface-2);
}
.wb-drawer-mt {
  margin-top: 7px;
}
.wb-drawer-sum {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 9px;
  font-family: var(--sans);
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text);
  cursor: pointer;
  list-style: none;
}
.wb-drawer-sum::-webkit-details-marker {
  display: none;
}
.wb-drawer-sum::after {
  content: '▾';
  font-size: 10px;
  color: var(--text-dim);
  margin-left: auto;
}
.wb-drawer[open] > .wb-drawer-sum::after {
  content: '▴';
}
.wb-drawer-badge {
  font-size: 10.5px;
  color: var(--text-muted);
}
.wb-drawer-body {
  padding: 0 9px 9px;
}

.wb-maint-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.wb-quick-form,
.wb-quick-pl {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.wb-quick-pl {
  margin-top: 8px;
}
</style>
