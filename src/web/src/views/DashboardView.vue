<script setup lang="ts">
/**
 * F1 · DIRECTOR — Industrial Broadcast Workbench.
 *
 * Full-bleed 3-pane split console matching the approved prototype:
 *  - Left Pane (270px): Quellen & Zapper (Streamers TAKE / +Q + live Discovery hits)
 *  - Center Pane (1fr): Dual PVW / PGM Monitor Bus, Quick-Bus & Soundboard-Pads, Regie-Queue Rack
 *  - Right Pane (310px): Telemetry Pipeline (2x2 OLED), compact Earnings bar, Live Chat Monitor & Maint
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  ChatAnalyticsSnapshot,
  DiscoveryHit,
  EarningsPeriod,
  QueueViewEntry,
  Streamer,
  TitlePreview,
} from '@/src/api/types';
import LivePreview from '@/src/components/LivePreview.vue';
import RegieQueue from '@/src/components/RegieQueue.vue';
import { useActions } from '@/src/composables/useActions';
import { useDiscoveryFeed } from '@/src/composables/useDiscoveryFeed';
import { useDiscoveryPanel } from '@/src/composables/useDiscoveryPanel';
import { useMediaQuery } from '@/src/composables/useMediaQuery';
import { runOptimistic } from '@/src/composables/useOptimistic';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import {
  formatBitrate,
  formatFps,
  formatNumber,
  formatSeconds,
  formatUptime,
} from '@/src/utils/format';
import { sortStreamersByLive } from '@/src/utils/sort-streamers';

const {
  store,
  refreshStatus,
  refreshStreamers,
  refreshPlaylists,
  refreshPlayback,
  refreshEarnings: syncEarnings,
  applyQueue,
} = useStore();
const { busyId, isEnabled, actions, runAction } = useActions();
const { open: discoveryOpen, openDiscoveryPanel } = useDiscoveryPanel();
const discoveryFeed = useDiscoveryFeed();
const { pushToast } = useToast();

const isMobile = useMediaQuery('(max-width: 720px)');
const mobileTab = ref<'sources' | 'monitor' | 'queue' | 'telem'>('monitor');
const streamerFilter = ref<'live' | 'all'>('live');
const streamerSearch = ref('');
const selectedPvwId = ref<string | null>(null);
const queueOpen = ref(false);
const queueLoopMode = computed<'off' | 'all' | 'one'>(
  () => store.queue?.loop_mode ?? (store.queue?.loop ? 'all' : 'off'),
);
const queueLoopLabel = computed(() => {
  switch (queueLoopMode.value) {
    case 'all':
      return '🔁 LOOP: ALLE';
    case 'one':
      return '🔂 LOOP: EINS';
    default:
      return '🔁 LOOP: AUS';
  }
});

const busy = ref<string | null>(null);
const refreshingEarnings = ref(false);
const quick = reactive({ tiktok: '', youtube_key: '', name: '' });
const selectedPlaylist = ref('');

const status = computed(() => store.status);
const state = computed(() => status.value?.state ?? null);
const isPaused = computed(() => state.value === 'paused');
const manualScreen = computed(() => status.value?.manual_screen ?? null);

const activeStreamer = computed<Streamer | null>(() => {
  const id = status.value?.active_streamer_id;
  if (!id) return null;
  return store.streamers.find((s) => s.id === id) ?? null;
});

const streamers = computed(() => sortStreamersByLive(store.streamers));
const liveStreamersCount = computed(() => streamers.value.filter((s) => s.status.online === true).length);

const filteredStreamers = computed(() => {
  const q = streamerSearch.value.trim().toLowerCase();
  const base =
    streamerFilter.value === 'live' && liveStreamersCount.value > 0
      ? streamers.value.filter((s) => s.status.online === true || s.status.active)
      : streamers.value;
  if (!q) return base;
  return base.filter(
    (s) => s.name.toLowerCase().includes(q) || s.tiktok.toLowerCase().includes(q),
  );
});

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
  if (nextQ) {
    return {
      kind: 'queue',
      title: nextQ.entry.label,
      sub: `${nextQ.entry.kind.toUpperCase()} · Cue #${nextQ.index + 1}`,
      tag: `QUEUE #${nextQ.index + 1}`,
      queueIndex: nextQ.index,
    };
  }
  const firstStandby = streamers.value.find((s) => s.status.online && !s.status.active);
  if (firstStandby) {
    return {
      kind: 'streamer',
      title: firstStandby.name,
      sub: `@${firstStandby.tiktok.replace(/^@/, '')} · LIVE`,
      tag: `STANDBY · PRIO ${firstStandby.priority}`,
      streamer: firstStandby,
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

const busStreamers = computed(() => streamers.value.slice(0, 2));
const soundboardPads = computed(() => (store.soundboard?.sounds ?? []).slice(0, 3));
const activeSoundboardIds = computed(() => new Set((store.soundboard?.playing ?? []).map((p) => p.id)));
const overlayMediaPads = computed(() => (store.overlayMedia?.entries ?? []).slice(0, 4));
const activeOverlayMediaIds = computed(() => {
  const ids = new Set(store.overlayMedia?.active_pinned_ids ?? []);
  if (store.overlayMedia?.active_trigger?.id) ids.add(store.overlayMedia.active_trigger.id);
  return ids;
});

const crtEnabled = ref(false);

async function syncCrtState(): Promise<void> {
  try {
    const s = await api.settings.get();
    crtEnabled.value = Boolean(s.overlays.crt?.enabled);
  } catch {
    /* ignore */
  }
}

async function toggleCrtNightVision(): Promise<void> {
  try {
    const current = await api.settings.get();
    const prevCrt = current.overlays.crt ?? {
      enabled: false,
      preset: 'nvg_green' as const,
      gain: 1.6,
      gamma: 0.7,
      scanlines: 0.35,
      vignette: 0.45,
      grain: 0.1,
      osd: true,
    };
    const nextEnabled = !prevCrt.enabled;
    await api.settings.update({
      overlays: { ...current.overlays, crt: { ...prevCrt, enabled: nextEnabled } },
    });
    crtEnabled.value = nextEnabled;
    pushToast(nextEnabled ? 'CRT-Nachtsichtfilter aktiviert.' : 'CRT-Nachtsichtfilter deaktiviert.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

void syncCrtState();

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

/* ---------------------------------------------------------------- preview */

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

/* ------------------------------------------------------------ chat & maint */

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
  await run('sink', () => api.system.restartSink(), 'YouTube-Sink wird neu gestartet.');
}

async function reloadYaml(): Promise<void> {
  await run('reload', () => api.system.reload(), 'Konfiguration neu geladen.');
}

async function cycleQueueLoop(): Promise<void> {
  const next =
    queueLoopMode.value === 'off' ? 'all' : queueLoopMode.value === 'all' ? 'one' : 'off';
  const msg =
    next === 'all'
      ? 'Regie-Queue: Loop über alle Einträge.'
      : next === 'one'
        ? 'Regie-Queue: Aktueller Eintrag wird wiederholt.'
        : 'Regie-Queue: Loop deaktiviert.';
  await run('queue-loop', () => api.playback.loop(next), msg);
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

async function submitQuickStart(): Promise<void> {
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
  await run('quickstart', async () => {
    const result = await api.quickstart(payload);
    quick.tiktok = '';
    quick.youtube_key = '';
    quick.name = '';
    return result;
  }, `${displayName} wird gestartet.`);
}

async function playSelectedPlaylist(): Promise<void> {
  const id = selectedPlaylist.value;
  if (!id) return;
  const playlist = store.playlists.find((entry) => entry.id === id);
  await run(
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
  void Promise.allSettled([refreshStatus(), refreshStreamers(), refreshPlaylists()]);
  discoveryFeed.start();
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
      <!-- ==================== LEFT PANE: QUELLEN & ZAPPER ==================== -->
      <aside class="pane mob-pane" :class="{ 'is-mob-active': mobileTab === 'sources' }" aria-label="Quellen und Zapper">
        <div class="pane-head">
          <span>QUELLEN &amp; ZAPPER</span>
          <span class="tally-pill mono" :class="{ 'is-live': liveStreamersCount > 0 }">
            <span class="led" aria-hidden="true"></span>
            {{ liveStreamersCount }} LIVE
          </span>
        </div>

        <div class="pane-scroll">
          <!-- Konfigurierte Streamer -->
          <section class="rack-section" aria-label="Konfigurierte Streamer">
            <div class="rack-label">
              <span>KONFIGURIERTE STREAMER</span>
              <span>TAKE / +Q</span>
            </div>

            <div class="wb-filter-bar">
              <label class="sr-only" for="wb-source-filter">Quelle filtern</label>
              <input
                id="wb-source-filter"
                v-model="streamerSearch"
                type="search"
                class="hw-input mono"
                placeholder="Quelle filtern…"
              />
              <button
                type="button"
                class="hw-btn sm"
                :class="{ 'is-active': streamerFilter === 'live' }"
                @click="streamerFilter = streamerFilter === 'live' ? 'all' : 'live'"
              >
                {{ streamerFilter === 'live' ? `LIVE (${liveStreamersCount})` : `ALLE (${streamers.length})` }}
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
                  @click="selectedPvwId = s.id"
                >
                  <span
                    class="dot"
                    :class="s.status.active ? 'live' : s.status.online ? 'pvw' : 'off'"
                    aria-hidden="true"
                  ></span>
                  <span class="row-info">
                    <span class="name">{{ s.name }}</span>
                    <span class="sub mono">@{{ s.tiktok.replace(/^@/, '') }} · Prio {{ s.priority }}</span>
                  </span>
                </button>
                <div class="row-actions">
                  <span v-if="s.status.active" class="hw-pgm-pill mono">PGM</span>
                  <template v-else>
                    <button
                      type="button"
                      class="hw-btn sm pvw"
                      :disabled="busy !== null || !s.enabled"
                      @click="playStreamerNow(s)"
                    >
                      TAKE
                    </button>
                    <button
                      type="button"
                      class="hw-btn sm"
                      :disabled="busy !== null"
                      @click="queueStreamer(s, 'end')"
                    >
                      + Q
                    </button>
                  </template>
                </div>
              </div>
              <div v-if="filteredStreamers.length === 0" class="wb-empty-note mono">
                Keine passenden Quellen.
              </div>
            </div>
          </section>

          <!-- Discovery Zapper (Live) -->
          <section class="rack-section" aria-label="Discovery Zapper Live">
            <div class="rack-label">
              <span>DISCOVERY ZAPPER (LIVE)</span>
              <button type="button" class="hw-link-btn mono" @click="openDiscoveryPanel()">
                ALLE ({{ discoveryFeed.totalLive.value }}) →
              </button>
            </div>

            <div v-if="discoveryLiveHits.length > 0" class="wb-row-list">
              <div
                v-for="hit in discoveryLiveHits"
                :key="hit.handle"
                class="hw-row"
              >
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
                    @click="openDiscoveryPanel({ query: hit.handle })"
                  >
                    VORHÖREN
                  </button>
                  <button
                    type="button"
                    class="hw-btn sm"
                    @click="discoveryFeed.handleQueue(hit, 'end')"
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
              @click="openDiscoveryPanel()"
            >
              Discovery-Zapper öffnen ({{ discoveryFeed.totalLive.value }} Live) →
            </button>
          </section>
        </div>
      </aside>

      <!-- ==================== CENTER PANE: DIRECTOR MONITOR BUS ==================== -->
      <section class="pane dark mob-pane" :class="{ 'is-mob-active': mobileTab === 'monitor' || mobileTab === 'queue' }" aria-label="Director Monitor Bus">
        <div class="pane-head">
          <span>DIRECTOR MONITOR BUS · DUAL PVW / PGM</span>
          <div class="wb-head-actions">
            <button
              type="button"
              class="hw-btn sm pvw"
              :disabled="busy !== null || pvwTarget.kind === 'empty'"
              @click="cutToPvw"
            >
              CUT → PVW
            </button>
            <button
              type="button"
              class="hw-btn sm amber"
              :class="{ 'is-lit': manualScreen === 'pause' }"
              :disabled="busy !== null"
              @click="toggleManualScreen('pause')"
            >
              HOLD SLATE
            </button>
            <button
              type="button"
              class="hw-btn sm"
              :disabled="!switchActionEnabled || busyId !== null"
              @click="runAction('stream.switch')"
            >
              UMSCHALTEN
            </button>
            <button
              type="button"
              class="hw-btn sm"
              :disabled="busy !== null || !status?.sink.running"
              @click="restartSink"
            >
              SINK NEU
            </button>
            <RouterLink to="/deck" class="hw-btn sm">Stream-Deck</RouterLink>
          </div>
        </div>

        <div class="pane-scroll wb-stage-scroll">
          <!-- Dual PVW / PGM Monitor Pair -->
          <div v-show="!isMobile || mobileTab === 'monitor'" class="dual-monitors">
            <!-- PVW · NEXT UP -->
            <section class="mon-box is-pvw" aria-label="Preview Monitor">
              <div class="mon-head">
                <span class="mon-tag pvw">PVW · NEXT UP</span>
                <span class="mono">{{ pvwTarget.tag }}</span>
              </div>
              <div class="mon-pvw-body">
                <span class="mon-pvw-title">{{ pvwTarget.title }}</span>
                <span class="mon-pvw-sub mono">{{ pvwTarget.sub }}</span>
                <div class="mon-pvw-btns">
                  <button
                    type="button"
                    class="hw-btn sm pvw"
                    :disabled="busy !== null || pvwTarget.kind === 'empty'"
                    @click="cutToPvw"
                  >
                    ▶ TAKE ON AIR
                  </button>
                  <button
                    v-if="pvwTarget.streamer"
                    type="button"
                    class="hw-btn sm"
                    :disabled="busy !== null"
                    @click="queueStreamer(pvwTarget.streamer, 'next')"
                  >
                    + NEXT
                  </button>
                </div>
              </div>
              <div class="mon-foot mono">
                <span>{{ pvwTarget.kind === 'empty' ? 'NO CUE LOADED' : 'READY FOR TAKE' }}</span>
                <span>PRIO AUTO</span>
              </div>
            </section>

            <!-- PGM · ON AIR -->
            <section class="mon-box" :class="`is-${pgmTallyMode}`" aria-label="Program Monitor">
              <div class="mon-head">
                <span class="mon-tag" :class="pgmTallyMode">
                  {{ pgmTallyMode === 'pgm' ? 'PGM · ON AIR' : pgmTallyMode === 'hold' ? 'HOLD · SLATE' : 'IDLE · STANDBY' }}
                </span>
                <span class="mono">
                  {{ status?.sink.running ? 'YOUTUBE RTMP' : 'SINK BEREIT' }}
                  <template v-if="activeStreamer"> · {{ activeStreamer.quality }}</template>
                </span>
              </div>
              <div class="mon-pgm-stage">
                <LivePreview :state="state" :embedded="true" />
              </div>
              <div class="mon-foot mono">
                <span>{{ pgmLabel }} · {{ formatUptime(status?.uptime_seconds) }}</span>
                <span>{{ formatBitrate(status?.sink.bitrate_kbps) }} · {{ formatFps(status?.sink.fps) }}</span>
              </div>
            </section>
          </div>

          <!-- Quick-Bus & Soundboard-Pads -->
          <section v-show="!isMobile || mobileTab === 'monitor'" class="bus-deck" aria-label="Quick-Bus und Soundboard">
            <div class="rack-label">
              <span>QUICK-BUS &amp; SOUNDBOARD-PADS</span>
              <span>DIRECT TRIGGER</span>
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
                @click="playStreamerNow(s)"
              >
                <span class="bus-k-idx mono">BUS 0{{ idx + 1 }} · {{ s.status.active ? 'PGM' : s.status.online ? 'LIVE' : 'OFF' }}</span>
                <span class="bus-k-name">{{ s.name }}</span>
              </button>

              <button
                type="button"
                class="bus-key"
                :class="{ 'active-amber': manualScreen === 'pause' }"
                :disabled="busy !== null"
                @click="toggleManualScreen('pause')"
              >
                <span class="bus-k-idx mono">SLATE 01</span>
                <span class="bus-k-name">Pausenscreen</span>
              </button>

              <button
                type="button"
                class="bus-key"
                :class="{ 'active-amber': manualScreen === 'startup' }"
                :disabled="busy !== null"
                @click="toggleManualScreen('startup')"
              >
                <span class="bus-k-idx mono">SLATE 02</span>
                <span class="bus-k-name">Startbildschirm</span>
              </button>

              <button
                type="button"
                class="bus-key"
                :class="{ 'active-pvw': crtEnabled }"
                @click="toggleCrtNightVision"
              >
                <span class="bus-k-idx mono">FX · {{ crtEnabled ? 'EIN' : 'AUS' }}</span>
                <span class="bus-k-name">CRT Nachtsicht</span>
              </button>

              <RouterLink to="/studio/overlays" class="bus-key">
                <span class="bus-k-idx mono">OVERLAY SZENE</span>
                <span class="bus-k-name">{{ status?.active_scene_name || 'Studio öffnen →' }}</span>
              </RouterLink>

              <button
                v-for="(pad, idx) in soundboardPads"
                :key="pad.id"
                type="button"
                class="bus-key"
                :class="{ 'active-pvw': activeSoundboardIds.has(pad.id) }"
                @click="triggerSoundboardPad(pad.id)"
              >
                <span class="bus-k-idx mono">SFX 0{{ idx + 1 }} · {{ pad.kind.toUpperCase() }}</span>
                <span class="bus-k-name">{{ pad.name }}</span>
              </button>

              <RouterLink v-if="soundboardPads.length === 0" to="/soundboard" class="bus-key">
                <span class="bus-k-idx mono">SOUNDBOARD</span>
                <span class="bus-k-name">Pads konfigurieren →</span>
              </RouterLink>

              <button
                v-for="(mediaItem, idx) in overlayMediaPads"
                :key="`om-${mediaItem.id}`"
                type="button"
                class="bus-key"
                :class="{ 'active-pvw': activeOverlayMediaIds.has(mediaItem.id) }"
                @click="triggerOverlayMediaPad(mediaItem.id)"
              >
                <span class="bus-k-idx mono">GFX 0{{ idx + 1 }} · {{ mediaItem.mode === 'pinned' ? 'PIN' : 'ALERT' }}</span>
                <span class="bus-k-name">{{ mediaItem.name }}</span>
              </button>
            </div>
          </section>

          <!-- Flush Regie-Queue Rack -->
          <section
            v-show="!isMobile || mobileTab === 'queue' || mobileTab === 'monitor'"
            class="rack-section wb-queue-rack"
            aria-label="Regie-Queue Verwaltung"
          >
            <div class="rack-label">
              <span>REGIE-QUEUE ({{ store.queue?.entries.length ?? 0 }} EINTRÄGE)</span>
              <div class="wb-queue-rack-tools">
                <button
                  type="button"
                  class="hw-btn sm"
                  :class="{ 'is-loop-active': queueLoopMode !== 'off' }"
                  :disabled="busy !== null"
                  title="Regie-Queue Loop-Modus wechseln (Aus → Alle → Eins)"
                  @click="cycleQueueLoop"
                >
                  {{ queueLoopLabel }}
                </button>
                <button
                  v-if="soundboardPads.length > 0"
                  type="button"
                  class="hw-btn sm pgm"
                  @click="api.soundboard.stop('all')"
                >
                  SFX STOPP
                </button>
                <button type="button" class="hw-btn sm" @click="queueOpen = !queueOpen">
                  {{ queueOpen ? 'Zuklappen ▲' : 'Queue bearbeiten ▼' }}
                </button>
              </div>
            </div>
            <div v-if="queueOpen || (isMobile && mobileTab === 'queue')" class="wb-queue-embed">
              <RegieQueue />
            </div>
          </section>
        </div>
      </section>

      <!-- ==================== RIGHT PANE: TELEMETRY & LIVE CHAT ==================== -->
      <aside class="pane mob-pane" :class="{ 'is-mob-active': mobileTab === 'telem' }" aria-label="Telemetrie und Live Chat">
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
              <button type="button" class="hw-btn sm" :disabled="busy !== null" @click="reloadYaml">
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
}

.ws-f1 {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: clamp(220px, 19vw, 320px) minmax(0, 1fr) clamp(250px, 22vw, 360px);
  gap: 1px;
  background: var(--border);
  overflow: hidden;
}

.pane {
  background: var(--surface-1);
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.pane.dark {
  background: var(--bg);
}

.pane-head {
  min-height: 30px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--border);
  padding: 4px 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 8px;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-muted);
  flex-shrink: 0;
}

.pane-scroll {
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

.tally-pill {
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
.tally-pill .led {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-dim);
}
.tally-pill.is-live {
  border-color: var(--success-border);
  background: var(--success-soft);
  color: var(--success);
}
.tally-pill.is-live .led {
  background: var(--success);
}

.rack-section {
  border-bottom: 1px solid var(--border);
  padding: 8px 10px;
}
.rack-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-dim);
}

.wb-filter-bar {
  display: flex;
  gap: 4px;
  margin-bottom: 6px;
}

.hw-input {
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
.hw-input:focus {
  outline: none;
  border-color: var(--accent);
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
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.row-info .sub {
  font-size: 10px;
  color: var(--text-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-actions {
  display: flex;
  gap: 3px;
  align-items: center;
  flex-shrink: 0;
}

.hw-pgm-pill {
  padding: 2px 6px;
  font-size: 9.5px;
  font-weight: 800;
  border-radius: 2px;
  background: var(--danger);
  color: #fff;
}

.pane-head,
.hw-btn,
.bus-key {
  scroll-margin-top: 96px;
}

/* Hardware Buttons */
.hw-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 0 8px;
  height: 28px;
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-top-color: var(--border-top);
  border-radius: 2px;
  color: var(--text);
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
  white-space: nowrap;
}
.hw-btn:hover:not(:disabled) {
  background: var(--surface-hover);
  color: var(--text-strong);
  text-decoration: none;
}
.hw-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.hw-btn.sm {
  height: 24px;
  padding: 0 7px;
  font-size: 10px;
}
.hw-btn.xs {
  height: 20px;
  padding: 0 6px;
  font-size: 9.5px;
}
.hw-btn.full-w {
  width: 100%;
}
.hw-btn.pvw {
  border-color: var(--success-border);
  background: var(--success-soft);
  color: var(--success);
}
.hw-btn.pvw:hover:not(:disabled) {
  background: var(--success);
  color: #022116;
}
.hw-btn.pgm {
  border-color: var(--danger-border);
  background: var(--danger-soft);
  color: var(--danger);
}
.hw-btn.amber {
  border-color: var(--warning-border);
  background: var(--warning-soft);
  color: var(--warning);
}
.hw-btn.amber.is-lit {
  background: var(--warning);
  color: #1a1000;
}
.hw-btn.primary {
  background: var(--accent);
  border-color: var(--accent-hover);
  color: var(--on-accent);
}
.hw-btn.is-active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}

.hw-link-btn {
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
  gap: 4px;
  flex-wrap: wrap;
  align-items: center;
}

/* Dual Monitors */
.dual-monitors {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
  gap: 8px;
}

.mon-box {
  position: relative;
  aspect-ratio: 16 / 9;
  min-height: 135px;
  background: var(--oled, #050608);
  border: 1px solid var(--border);
  border-radius: 2px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  overflow: hidden;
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
  font-family: var(--mono);
  font-size: 15px;
  font-weight: 800;
  color: var(--text-strong);
}
.mon-pvw-sub {
  font-size: 11px;
  color: var(--text-muted);
}
.mon-pvw-btns {
  display: flex;
  gap: 5px;
  margin-top: 4px;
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

/* Bus Deck */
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
  font-size: 9px;
  color: var(--text-dim);
}
.bus-k-name {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Queue Rack Embed */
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
.hw-btn.is-loop-active {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: var(--accent-text);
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

/* Right Pane Telemetry & Chat */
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

.wb-empty-note {
  font-size: 10.5px;
  color: var(--text-dim);
  padding: 8px 4px;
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
  }
  .ws-f1 {
    grid-template-columns: minmax(210px, 34%) minmax(0, 1fr);
    overflow: visible;
  }
  .ws-f1 > aside:last-child {
    grid-column: 1 / -1;
  }
  .pane-scroll {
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
  .mob-pane {
    display: none;
  }
  .mob-pane.is-mob-active {
    display: flex;
  }
  .hw-btn,
  .hw-btn.sm {
    min-height: 36px;
  }
  .wb-head-actions .hw-btn {
    min-height: 36px;
  }
  .pane-head {
    padding: 6px 8px;
  }
}
</style>
