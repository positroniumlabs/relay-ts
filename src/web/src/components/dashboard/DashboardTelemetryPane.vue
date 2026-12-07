<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { ChatAnalyticsSnapshot, EarningsPeriod, TitlePreview } from '@/src/api/types';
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
const titlePreview = ref<TitlePreview | null>(null);

async function sendChatTest(): Promise<void> {
  if (!chatTest.text.trim()) return;
  sendingChat.value = true;
  try {
    await api.chat.test(chatTest.username.trim() || 'Regie', chatTest.text.trim());
    chatTest.text = '';
    void refreshPreview();
    pushToast('Regie-Nachricht ans Overlay gesendet.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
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
    await api.earnings.refresh();
    await syncEarnings();
    pushToast('Einnahmen aktualisiert.', 'success');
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
      <span>TELEMETRY &amp; LIVE CHAT</span>
      <span class="mono">{{ status?.watchdog.stall_count ?? 0 }} STALLS</span>
    </div>

    <div class="pane-scroll">
      <!-- Signal Pipeline 2x2 OLED -->
      <section class="rack-section" aria-label="Signal Pipeline">
        <div class="rack-label">
          <span>SIGNAL PIPELINE</span>
          <span>CFR · 2S IDR</span>
        </div>
        <div class="telem-grid">
          <div class="telem-cell">
            <span class="t-k">Ingest Source</span>
            <span class="t-v" :class="status?.source.connected ? 'good' : ''">
              {{ status?.source.connected ? formatBitrate(status.source.bitrate_kbps) : 'OFFLINE' }}
            </span>
            <span class="t-s mono">Rec: {{ status?.source.reconnects ?? 0 }} · yt-dlp</span>
          </div>
          <div class="telem-cell">
            <span class="t-k">Delay Buffer</span>
            <span class="t-v" :class="(status?.relay.buffer_seconds ?? 0) > 0 ? 'accent' : ''">
              {{ (status?.relay.buffer_seconds ?? 0).toFixed(1) }} s
            </span>
            <span class="t-s mono">
              {{ status?.relay.catching_up ? `Catchup ${status.relay.pacing_multiplier ?? 1.01}×` : `Ziel ${status?.relay.delay_seconds ?? 0}s` }}
            </span>
          </div>
          <div class="telem-cell">
            <span class="t-k">YouTube Sink</span>
            <span class="t-v" :class="status?.sink.running ? 'good' : ''">
              {{ status?.sink.running ? formatBitrate(status.sink.bitrate_kbps) : 'AUS' }}
            </span>
            <span class="t-s mono">{{ formatFps(status?.sink.fps) }} · Speed {{ status?.sink.speed ?? '–' }}</span>
          </div>
          <div class="telem-cell">
            <span class="t-k">Dropped / DTS</span>
            <span
              class="t-v"
              :class="(status?.sink.dts_errors ?? 0) > 0 || (status?.watchdog.stall_count ?? 0) > 0 ? 'warn' : 'good'"
            >
              {{ status?.sink.dropped_frames ?? 0 }} / {{ status?.sink.dts_errors ?? 0 }}
            </span>
            <span class="t-s mono">
              {{ status?.sink.silence_active ? 'STILLE WARN' : 'Signal OK' }}
            </span>
          </div>
        </div>
      </section>

      <!-- Compact Einnahmen Bar -->
      <section class="rack-section" aria-label="Einnahmen Kurzansicht">
        <div class="rack-label">
          <span>EINNAHMEN</span>
          <button
            type="button"
            class="hw-link-btn mono"
            :disabled="refreshingEarnings"
            @click="refreshEarnings"
          >
            {{ refreshingEarnings ? 'LÄDT…' : '↻ SYNC' }}
          </button>
        </div>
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
        </div>
        <div class="oled wb-earnings-oled">
          <span class="wb-earn-val mono">{{ earningsAmountText }}</span>
          <span class="wb-earn-sub mono">{{ earningsCoinsText }} · {{ earningsGiftsText }}</span>
        </div>
      </section>

      <!-- Live Chat Monitor & Wartung -->
      <section class="rack-section" aria-label="Live Chat Monitor und Wartung">
        <div class="rack-label">
          <span>LIVE CHAT MONITOR</span>
          <span>{{ status?.chat.enabled ? 'CANVAS ON' : 'AUS' }}</span>
        </div>

        <div class="oled wb-chat-status mono">
          <span>{{ status?.chat.viewers != null ? `${formatNumber(status.chat.viewers)} Zuschauer` : '0 Zuschauer' }}</span>
          <span>{{ chatAnalytics?.total_messages ?? status?.chat.messages ?? 0 }} Nachr.</span>
        </div>

        <div class="wb-overlay-thumb">
          <img :src="previewUrl" alt="Chat-Overlay-Vorschau" />
        </div>

        <form class="wb-chat-send" @submit.prevent="sendChatTest">
          <label class="sr-only" for="dash-chat-text">Testnachricht ins Overlay</label>
          <input
            id="dash-chat-text"
            v-model="chatTest.text"
            type="text"
            class="hw-input mono"
            maxlength="300"
            placeholder="Regie-Nachricht ins Overlay…"
          />
          <button
            type="submit"
            class="hw-btn sm primary"
            :disabled="sendingChat || !chatTest.text.trim()"
          >
            SEND
          </button>
        </form>

        <div v-if="titlePreview" class="wb-title-row">
          <input
            aria-label="YouTube-Titel"
            class="hw-input mono"
            :value="titlePreview.title"
            type="text"
            readonly
          />
          <button type="button" class="hw-btn sm" @click="copyTitle">COPY</button>
        </div>

        <div class="wb-maint-row">
          <button type="button" class="hw-btn sm" :disabled="busy !== null" @click="emit('reloadYaml')">
            YAML RELOAD
          </button>
          <RouterLink to="/settings" class="hw-btn sm">SYSTEM →</RouterLink>
        </div>

        <details class="wb-quick-acc">
          <summary class="mono">Schnellstart &amp; Playlist</summary>
          <form class="wb-quick-form" @submit.prevent="submitQuickStart">
            <input v-model="quick.tiktok" type="text" class="hw-input mono" placeholder="@username" autocomplete="off" aria-label="TikTok Handle" />
            <input v-model="quick.youtube_key" type="password" class="hw-input mono" placeholder="YouTube Stream-Key" autocomplete="new-password" aria-label="YouTube Stream-Key" />
            <button type="submit" class="hw-btn sm primary" :disabled="busy === 'quickstart'">Jetzt starten</button>
          </form>
          <div v-if="store.playlists.length > 0" class="wb-quick-pl">
            <select v-model="selectedPlaylist" class="hw-input mono" aria-label="Playlist auswählen">
              <option v-for="pl in store.playlists" :key="pl.id" :value="pl.id">
                {{ pl.name }} ({{ pl.channels.length }})
              </option>
            </select>
            <button type="button" class="hw-btn sm" :disabled="busy === 'playlist' || !selectedPlaylist" @click="playSelectedPlaylist">
              Play PL
            </button>
          </div>
        </details>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.telem-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(105px, 1fr));
  gap: 5px;
}
.telem-cell {
  background: var(--oled, #07080a);
  border: 1px solid var(--border);
  border-radius: 2px;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.t-k {
  font-family: var(--mono);
  font-size: 9px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-dim);
}
.t-v {
  font-family: var(--mono);
  font-size: 14px;
  font-weight: 800;
  color: var(--text-strong);
}
.t-v.good { color: var(--success); }
.t-v.warn { color: var(--warning); }
.t-v.accent { color: var(--accent-text); }
.t-s {
  font-size: 9.5px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.oled {
  background: var(--oled, #07080a);
  border: 1px solid var(--border);
  border-radius: 2px;
  padding: 6px 8px;
}

.wb-period-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(44px, 1fr));
  gap: 3px;
  margin-bottom: 5px;
}

.wb-earnings-oled {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 8px;
}
.wb-earn-val {
  font-size: 16px;
  font-weight: 800;
  color: var(--success);
}
.wb-earn-sub {
  font-size: 10px;
  color: var(--text-dim);
  white-space: nowrap;
}

.wb-chat-status {
  display: flex;
  justify-content: space-between;
  font-size: 10.5px;
  color: var(--accent-text);
  margin-bottom: 5px;
}

.wb-overlay-thumb {
  border: 1px solid var(--border);
  border-radius: 2px;
  background: #000;
  overflow: hidden;
  aspect-ratio: 16 / 9;
  margin-bottom: 6px;
}
.wb-overlay-thumb img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.wb-chat-send,
.wb-title-row {
  display: flex;
  gap: 4px;
  margin-bottom: 5px;
}

.wb-maint-row {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 6px;
}

.wb-quick-acc summary {
  font-size: 10px;
  font-weight: 700;
  color: var(--text-muted);
  cursor: pointer;
  padding: 4px 0;
}
.wb-quick-form,
.wb-quick-pl {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 5px;
}
</style>
