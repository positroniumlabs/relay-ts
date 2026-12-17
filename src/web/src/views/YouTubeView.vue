<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, errorMessage } from '@/src/api/client';
import type {
  YouTubeBroadcast,
  YouTubeBroadcastInput,
  YouTubeStatus,
} from '@/src/api/types';
import ViewSubTabs, { type ViewSubTabItem } from '@/src/components/ViewSubTabs.vue';
import YouTubeBroadcastEditor from '@/src/components/YouTubeBroadcastEditor.vue';
import YouTubeAutoLiveTab from '@/src/components/youtube/YouTubeAutoLiveTab.vue';
import YouTubeBroadcastsTab from '@/src/components/youtube/YouTubeBroadcastsTab.vue';
import YouTubeConnectionTab from '@/src/components/youtube/YouTubeConnectionTab.vue';
import { useAutoLive } from '@/src/composables/useAutoLive';
import { confirmAction } from '@/src/composables/useConfirm';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { useYouTubeAutoLiveSettings } from '@/src/composables/useYouTubeAutoLiveSettings';
import { sortStreamersByPriority } from '@/src/utils/sort-streamers';

type YouTubeViewTab = 'broadcasts' | 'autolive' | 'connection';

const { pushToast } = useToast();
const { store, refreshStreamers } = useStore();
const {
  settingsSnapshot: autoLiveSettingsSnapshot,
  automationState,
  statusAutoLive,
  assistTransitioning,
  refreshAutoLive,
  refreshAutomationState,
  syncAutoLiveSnapshot,
  recheckAutoLive,
  clearAutoLiveCooldown,
  syncYouTubeMetadataNow,
  goLiveFromAssistHint,
} = useAutoLive();
const route = useRoute();
const router = useRouter();

const status = ref<YouTubeStatus | null>(null);
const loading = ref(true);
const connecting = ref(false);
const disconnecting = ref(false);
const error = ref('');
const broadcasts = ref<YouTubeBroadcast[]>([]);
const broadcastsLoading = ref(false);
const broadcastsError = ref('');
const broadcastsFetchedAt = ref<string | null>(null);
const thumbnailInputRef = ref<HTMLInputElement | null>(null);
const targetThumbnailBroadcast = ref<YouTubeBroadcast | null>(null);
const uploadingThumbnailId = ref<string | null>(null);
const editorOpen = ref(false);
const editing = ref<YouTubeBroadcast | null>(null);
const saving = ref(false);
const editorError = ref('');
const actingId = ref<string | null>(null);

const {
  automationSaving,
  metadataCooldownSeconds,
  metadataDailyCreditLimit,
  autoStartWindowMinutes,
  autoStartDelaySeconds,
  autoStopDelaySeconds,
  autoStopIdleMinutes,
  autoTransitionRetries,
  autoTransitionBackoffSeconds,
  autoStartTimeWindow,
  onlineSettings,
  preferredAutoMode,
  preemptHigherPriority,
  assistFallbackMode,
  assistFallbackOfflineMinutes,
  idleAllowWhileScreen,
  autoLiveDisconnectGraceSeconds,
  offlineFallbackTarget,
  preferredSaving,
  templateSaving,
  broadcastTemplate,
  globalKeyEnabled,
  globalKeySet,
  globalKeyInput,
  globalKeyTitleTemplate,
  youtubeRtmpUrl,
  globalKeySaving,
  hydrateFromSettings,
  saveGlobalKey,
  saveAutomation,
  savePreferredAutoMode,
  saveBroadcastTemplate,
} = useYouTubeAutoLiveSettings({
  status,
  syncAutoLiveSnapshot,
  refreshAutomationState,
  refreshAutoLive,
  refreshStreamers,
  notify: (message, tone) => pushToast(message, tone),
});

watch(autoLiveSettingsSnapshot, (next) => {
  if (next) hydrateFromSettings(next);
});

const CALLBACK_ERRORS: Record<string, string> = {
  cancelled: 'Die Verbindung wurde abgebrochen.',
  state_invalid: 'Die Anmelde-Sitzung ist abgelaufen. Bitte erneut verbinden.',
  exchange_failed: 'Google hat die Anmeldung abgelehnt. Bitte erneut versuchen.',
  not_configured: 'Google-Client-ID oder Client-Secret fehlen in der Konfiguration.',
};

const connected = computed(() => status.value?.connected ?? false);
const activeTab = computed<YouTubeViewTab>({
  get: () => {
    const raw = route.query.view;
    if (raw === 'autolive' || raw === 'connection') return raw;
    if (!connected.value && status.value !== null && raw === undefined) return 'connection';
    return 'broadcasts';
  },
  set: (next) => {
    void router.replace({
      path: '/youtube',
      query: next === 'broadcasts' ? {} : { view: next },
    });
  },
});

const tabs = computed<ViewSubTabItem[]>(() => [
  { id: 'broadcasts', label: 'Broadcasts & Chat', badge: connected.value ? broadcasts.value.length : undefined },
  { id: 'autolive', label: 'Auto-Live & Baukasten' },
  { id: 'connection', label: 'Verbindung & Key' },
]);

const relayIngestStreamer = computed(() => {
  const candidates = sortStreamersByPriority(
    store.streamers.filter((streamer) => streamer.enabled && streamer.youtube_key_set),
  );
  return (
    candidates.find((streamer) => streamer.status.active) ??
    candidates.find((streamer) => streamer.preferred) ??
    candidates[0] ??
    null
  );
});

const accountLabel = computed(() => {
  const account = status.value?.account;
  if (!account) return '';
  return account.channel_title || account.channel_id || 'YouTube-Konto';
});

const callbackError = computed(() => {
  const value = route.query.error;
  return typeof value === 'string' ? (CALLBACK_ERRORS[value] ?? 'Verbindung fehlgeschlagen.') : '';
});

async function load(): Promise<void> {
  loading.value = true;
  error.value = '';
  try {
    const [ytStatus, settings] = await Promise.all([
      api.youtube.status(),
      api.settings.get().catch(() => null),
    ]);
    status.value = ytStatus;
    hydrateFromSettings(settings);
    if (ytStatus.connected) {
      void refreshAutomationState(true);
    }
  } catch (err) {
    error.value = errorMessage(err);
  } finally {
    loading.value = false;
  }
}

async function loadBroadcasts(preserveItem?: YouTubeBroadcast): Promise<void> {
  if (!status.value?.connected) {
    broadcasts.value = [];
    return;
  }
  broadcastsLoading.value = true;
  broadcastsError.value = '';
  try {
    const data = await api.youtube.broadcasts();
    const items = [...data.items];
    if (preserveItem && !items.some((item) => item.id === preserveItem.id)) {
      items.unshift(preserveItem);
    }
    broadcasts.value = items;
    broadcastsFetchedAt.value = data.fetched_at;
  } catch (err) {
    broadcastsError.value = errorMessage(err);
  } finally {
    broadcastsLoading.value = false;
  }
}

async function refresh(): Promise<void> {
  await load();
  await loadBroadcasts();
}

function openCreate(): void {
  editing.value = null;
  editorError.value = '';
  editorOpen.value = true;
}

function openEdit(broadcast: YouTubeBroadcast): void {
  editing.value = broadcast;
  editorError.value = '';
  editorOpen.value = true;
}

function triggerThumbnailUpload(broadcast: YouTubeBroadcast): void {
  if (actingId.value !== null || uploadingThumbnailId.value !== null) return;
  targetThumbnailBroadcast.value = broadcast;
  if (thumbnailInputRef.value) {
    thumbnailInputRef.value.value = '';
    thumbnailInputRef.value.click();
  }
}

async function onThumbnailFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  const broadcast = targetThumbnailBroadcast.value;
  if (!file || !broadcast) return;

  if (file.size > 2 * 1024 * 1024) {
    pushToast('Das Bild darf maximal 2 MB groß sein.', 'error');
    input.value = '';
    return;
  }
  if (!['image/jpeg', 'image/png'].includes(file.type)) {
    pushToast('Nur JPEG- oder PNG-Dateien sind als Thumbnail erlaubt.', 'error');
    input.value = '';
    return;
  }

  uploadingThumbnailId.value = broadcast.id;
  try {
    const res = await api.youtube.uploadThumbnail(broadcast.id, file);
    if (res.ok && res.thumbnail_url) {
      broadcast.thumbnail_url = res.thumbnail_url;
    }
    pushToast('Thumbnail erfolgreich hochgeladen und zugewiesen.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    uploadingThumbnailId.value = null;
    targetThumbnailBroadcast.value = null;
    input.value = '';
  }
}

async function applyAutoSlateThumbnail(broadcast: YouTubeBroadcast): Promise<void> {
  if (actingId.value !== null || uploadingThumbnailId.value !== null) return;
  uploadingThumbnailId.value = broadcast.id;
  try {
    const res = await api.youtube.uploadSlateThumbnail(broadcast.id, {
      badge: 'AUTOLIVE',
      template: broadcastTemplate.value,
    });
    if (res.ok && res.thumbnail_url) {
      broadcast.thumbnail_url = res.thumbnail_url;
    }
    pushToast('AUTOLIVE-Thumbnail-Slate erzeugt und hochgeladen.', 'success');
    await load();
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    uploadingThumbnailId.value = null;
  }
}

async function saveBroadcast(payload: {
  id: string | null;
  body: YouTubeBroadcastInput;
}): Promise<void> {
  saving.value = true;
  editorError.value = '';
  try {
    if (payload.id) {
      await api.youtube.updateBroadcast(payload.id, payload.body);
      pushToast('Broadcast aktualisiert.', 'success');
    } else {
      await api.youtube.createBroadcast(payload.body);
      pushToast('Broadcast angelegt.', 'success');
    }
    editorOpen.value = false;
    editing.value = null;
    await loadBroadcasts();
  } catch (err) {
    editorError.value = errorMessage(err);
  } finally {
    saving.value = false;
  }
}

async function runAction(
  broadcast: YouTubeBroadcast,
  action: () => Promise<unknown>,
  message: string,
  options?: { nextStatus?: string; nextPrivacy?: string; deleted?: boolean },
): Promise<void> {
  actingId.value = broadcast.id;
  try {
    await action();
    let optimisticItem: YouTubeBroadcast | undefined;
    if (options?.deleted) {
      broadcasts.value = broadcasts.value.filter((item) => item.id !== broadcast.id);
    } else if (options?.nextStatus || options?.nextPrivacy) {
      optimisticItem = {
        ...broadcast,
        ...(options.nextStatus ? { status: options.nextStatus } : {}),
        ...(options.nextPrivacy ? { privacy: options.nextPrivacy } : {}),
      };
      broadcasts.value = broadcasts.value.map((item) =>
        item.id === broadcast.id ? optimisticItem! : item,
      );
    }
    pushToast(message, 'success');
    await loadBroadcasts(optimisticItem);
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    actingId.value = null;
  }
}

async function assignToRelay(broadcast: YouTubeBroadcast): Promise<void> {
  const target = relayIngestStreamer.value;
  if (!target) {
    pushToast('Kein RELAY-Ingest konfiguriert.', 'error');
    return;
  }
  if (
    !(await confirmAction(
      `Broadcast „${broadcast.title}“ an den RELAY-Ingest von ${target.name} binden?`,
      { title: 'Ingest zuordnen', confirmLabel: 'Zuweisen', tone: 'primary' },
    ))
  ) {
    return;
  }
  actingId.value = broadcast.id;
  try {
    await api.youtube.assignBroadcast(broadcast.id, target.id);
    pushToast('Broadcast an den RELAY-Ingest gebunden.', 'success');
    await loadBroadcasts();
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    actingId.value = null;
  }
}

async function startBroadcast(broadcast: YouTubeBroadcast): Promise<void> {
  if (
    !(await confirmAction(`Broadcast „${broadcast.title}“ jetzt live schalten?`, {
      title: 'Broadcast live schalten',
      confirmLabel: 'Live schalten',
      tone: 'primary',
    }))
  ) {
    return;
  }
  await runAction(
    broadcast,
    () => api.youtube.transitionBroadcast(broadcast.id, 'live'),
    'Broadcast ist live.',
    { nextStatus: 'live' },
  );
}

async function completeBroadcast(broadcast: YouTubeBroadcast): Promise<void> {
  if (
    !(await confirmAction(`Broadcast „${broadcast.title}“ beenden?`, {
      title: 'Broadcast beenden',
      confirmLabel: 'Beenden',
    }))
  ) {
    return;
  }
  await runAction(
    broadcast,
    () => api.youtube.transitionBroadcast(broadcast.id, 'complete'),
    'Broadcast beendet.',
    { nextStatus: 'complete' },
  );
}

async function publishBroadcast(broadcast: YouTubeBroadcast): Promise<void> {
  if (
    !(await confirmAction(`Broadcast „${broadcast.title}“ öffentlich stellen?`, {
      title: 'Broadcast veröffentlichen',
      confirmLabel: 'Veröffentlichen',
      tone: 'primary',
    }))
  ) {
    return;
  }
  await runAction(
    broadcast,
    () => api.youtube.publishBroadcast(broadcast.id),
    'Broadcast ist jetzt öffentlich.',
    { nextPrivacy: 'public' },
  );
}

async function removeBroadcast(broadcast: YouTubeBroadcast): Promise<void> {
  if (
    !(await confirmAction(`Broadcast „${broadcast.title}“ endgültig löschen?`, {
      title: 'Broadcast löschen',
      confirmLabel: 'Löschen',
    }))
  ) {
    return;
  }
  await runAction(
    broadcast,
    () => api.youtube.deleteBroadcast(broadcast.id),
    'Broadcast gelöscht.',
    { deleted: true },
  );
}

async function connect(): Promise<void> {
  connecting.value = true;
  error.value = '';
  try {
    const { url } = await api.youtube.start();
    window.location.assign(url);
  } catch (err) {
    error.value = errorMessage(err);
    connecting.value = false;
  }
}

async function disconnect(): Promise<void> {
  disconnecting.value = true;
  error.value = '';
  try {
    status.value = await api.youtube.disconnect();
    broadcasts.value = [];
    broadcastsFetchedAt.value = null;
    pushToast('YouTube-Konto getrennt.', 'success');
  } catch (err) {
    error.value = errorMessage(err);
  } finally {
    disconnecting.value = false;
  }
}

onMounted(async () => {
  await load();
  if (status.value?.connected) await loadBroadcasts();
  if (route.query.connected === '1') {
    pushToast('YouTube-Konto verbunden.', 'success');
    await router.replace({ path: '/youtube' });
  } else if (route.query.error) {
    await router.replace({ path: '/youtube' });
  } else if (route.query.connected === '0') {
    await router.replace({ path: '/youtube' });
  }
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>YouTube &amp; Auto-Live</h1>
      </div>
      <div class="page-actions">
        <button
          v-if="connected"
          type="button"
          class="btn btn-primary"
          @click="openCreate"
        >
          Broadcast anlegen
        </button>
        <button type="button" class="btn btn-ghost" :disabled="loading" @click="refresh()">
          Aktualisieren
        </button>
      </div>
    </div>

    <div v-if="error" class="alert alert-error" role="alert">{{ error }}</div>
    <div v-if="callbackError" class="alert alert-error" role="alert">{{ callbackError }}</div>

    <div v-if="loading && !status" class="card empty">
      <span class="spinner spinner-lg" aria-hidden="true"></span>
      <p>YouTube-Status wird geladen…</p>
    </div>

    <template v-else-if="status">
      <ViewSubTabs
        v-model="activeTab"
        :tabs="tabs"
        aria-label="YouTube-Bereiche"
      />

      <YouTubeBroadcastsTab
        v-if="activeTab === 'broadcasts'"
        :connected="connected"
        :broadcasts="broadcasts"
        :broadcasts-loading="broadcastsLoading"
        :broadcasts-error="broadcastsError"
        :broadcasts-fetched-at="broadcastsFetchedAt"
        :acting-id="actingId"
        :uploading-thumbnail-id="uploadingThumbnailId"
        @trigger-thumbnail="triggerThumbnailUpload"
        @apply-auto-slate="applyAutoSlateThumbnail"
        @assign-to-relay="assignToRelay"
        @start="startBroadcast"
        @complete="completeBroadcast"
        @publish="publishBroadcast"
        @edit="openEdit"
        @remove="removeBroadcast"
        @open-connection="activeTab = 'connection'"
      />

      <YouTubeAutoLiveTab
        v-else-if="activeTab === 'autolive'"
        v-model:preferred-auto-mode="preferredAutoMode"
        v-model:assist-fallback-mode="assistFallbackMode"
        v-model:assist-fallback-offline-minutes="assistFallbackOfflineMinutes"
        v-model:idle-allow-while-screen="idleAllowWhileScreen"
        v-model:auto-live-disconnect-grace-seconds="autoLiveDisconnectGraceSeconds"
        v-model:offline-fallback-target="offlineFallbackTarget"
        v-model:broadcast-template="broadcastTemplate"
        v-model:metadata-cooldown-seconds="metadataCooldownSeconds"
        v-model:metadata-daily-credit-limit="metadataDailyCreditLimit"
        v-model:auto-start-window-minutes="autoStartWindowMinutes"
        v-model:auto-start-delay-seconds="autoStartDelaySeconds"
        v-model:auto-stop-delay-seconds="autoStopDelaySeconds"
        v-model:auto-stop-idle-minutes="autoStopIdleMinutes"
        v-model:auto-transition-retries="autoTransitionRetries"
        v-model:auto-transition-backoff-seconds="autoTransitionBackoffSeconds"
        v-model:auto-start-time-window="autoStartTimeWindow"
        :connected="connected"
        :automation="status.automation"
        :automation-state="automationState"
        :status-auto-live="statusAutoLive"
        :assist-transitioning="assistTransitioning"
        :online-settings="onlineSettings"
        :preempt-higher-priority="preemptHigherPriority"
        :preferred-saving="preferredSaving"
        :automation-saving="automationSaving"
        :template-saving="templateSaving"
        :streamers="store.streamers"
        :playlists="store.playlists"
        @save-preferred-auto-mode="savePreferredAutoMode"
        @save-automation="saveAutomation"
        @save-broadcast-template="saveBroadcastTemplate"
        @go-live-hint="goLiveFromAssistHint"
        @refresh-state="refreshAutomationState(true)"
        @recheck-auto-live="recheckAutoLive"
        @clear-cooldown="clearAutoLiveCooldown"
        @sync-metadata-now="syncYouTubeMetadataNow"
        @open-connection="activeTab = 'connection'"
      />

      <YouTubeConnectionTab
        v-else
        v-model:global-key-enabled="globalKeyEnabled"
        v-model:global-key-input="globalKeyInput"
        v-model:global-key-title-template="globalKeyTitleTemplate"
        v-model:youtube-rtmp-url="youtubeRtmpUrl"
        :status="status"
        :connected="connected"
        :account-label="accountLabel"
        :connecting="connecting"
        :disconnecting="disconnecting"
        :global-key-set="globalKeySet"
        :global-key-saving="globalKeySaving"
        @connect="connect"
        @disconnect="disconnect"
        @save-global-key="saveGlobalKey"
      />
    </template>

    <input
      ref="thumbnailInputRef"
      type="file"
      accept="image/jpeg,image/png"
      class="sr-only"
      aria-hidden="true"
      @change="onThumbnailFileSelected"
    />

    <YouTubeBroadcastEditor
      :open="editorOpen"
      :broadcast="editing"
      :streamers="store.streamers"
      :saving="saving"
      :error="editorError"
      @close="editorOpen = false"
      @save="saveBroadcast"
    />
  </div>
</template>
