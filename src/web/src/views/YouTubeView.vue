<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, errorMessage } from '@/src/api/client';
import type {
  AssistFallbackMode,
  AutoStartTimeWindow,
  BroadcastTemplateSettings,
  OnlineSettings,
  PreferredAutoMode,
  YouTubeBroadcast,
  YouTubeBroadcastInput,
  YouTubeStatus,
} from '@/src/api/types';
import ViewSubTabs, { type ViewSubTabItem } from '@/src/components/ViewSubTabs.vue';
import YouTubeBroadcastEditor from '@/src/components/YouTubeBroadcastEditor.vue';
import YouTubeAutoLiveTab, {
  type YouTubeAutomationPatch,
} from '@/src/components/youtube/YouTubeAutoLiveTab.vue';
import YouTubeBroadcastsTab from '@/src/components/youtube/YouTubeBroadcastsTab.vue';
import YouTubeConnectionTab from '@/src/components/youtube/YouTubeConnectionTab.vue';
import { useAutoLive } from '@/src/composables/useAutoLive';
import { confirmAction } from '@/src/composables/useConfirm';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { sortStreamersByPriority } from '@/src/utils/sort-streamers';

type YouTubeViewTab = 'broadcasts' | 'autolive' | 'connection';

const { pushToast } = useToast();
const { store, refreshStreamers } = useStore();
const {
  automationState,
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
const automationSaving = ref(false);
const metadataCooldownSeconds = ref(120);
const metadataDailyCreditLimit = ref(2000);
const autoStartWindowMinutes = ref(30);
const autoStartDelaySeconds = ref(0);
const autoStopDelaySeconds = ref(0);
const autoStopIdleMinutes = ref(15);
const autoTransitionRetries = ref(2);
const autoTransitionBackoffSeconds = ref(3);
const autoStartTimeWindow = ref<AutoStartTimeWindow>({
  enabled: false,
  days: [0, 1, 2, 3, 4, 5, 6],
  start_time: '18:00',
  end_time: '23:00',
  timezone: 'Europe/Berlin',
});

const onlineSettings = ref<OnlineSettings | null>(null);
const preferredAutoMode = ref<PreferredAutoMode>('off');
const preemptHigherPriority = ref(true);
const assistFallbackMode = ref<AssistFallbackMode>('off');
const assistFallbackOfflineMinutes = ref(0);
const idleAllowWhileScreen = ref(false);
const offlineFallbackTarget = ref('');
const preferredSaving = ref(false);
const templateSaving = ref(false);
const broadcastTemplate = ref<BroadcastTemplateSettings>({
  title_separator: ' · ',
  title_modules: [
    { id: 'streamer', label: 'Streamer-Name', enabled: true, value: '{streamer}' },
    { id: 'tiktok_title', label: 'TikTok-Titel', enabled: true, value: '{tiktok_title}' },
    { id: 'badge', label: 'LIVE-Tag', enabled: true, value: 'LIVE' },
    { id: 'date', label: 'Datum', enabled: false, value: '{date}' },
  ],
  description_modules: [
    {
      id: 'intro',
      label: 'Einleitung',
      enabled: true,
      kind: 'intro',
      content: 'Willkommen im Live-Restream von {streamer} (@{handle})!',
    },
    {
      id: 'streamer_info',
      label: 'Stream-Details',
      enabled: true,
      kind: 'streamer_info',
      content: 'TikTok-Titel: {tiktok_title}\nKanal: {tiktok_url}\nGestartet am {date} um {time} Uhr',
    },
    {
      id: 'streamer_note',
      label: 'Streamer-Hinweis',
      enabled: true,
      kind: 'streamer_note',
      content: '{streamer_note}',
    },
    {
      id: 'hashtags',
      label: 'Hashtags',
      enabled: true,
      kind: 'hashtags',
      content: '#tiktoklive #livestream #{handle_clean}',
    },
  ],
});

const globalKeyEnabled = ref(false);
const globalKeySet = ref(false);
const globalKeyInput = ref('');
const globalKeyTitleTemplate = ref('{name} – LIVE');
const youtubeRtmpUrl = ref('');
const globalKeySaving = ref(false);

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

watch(
  () => status.value?.automation,
  (automation) => {
    if (!automation) return;
    metadataCooldownSeconds.value = automation.metadata_update_cooldown_seconds ?? 120;
    metadataDailyCreditLimit.value = automation.metadata_daily_credit_limit ?? 2000;
    autoStartWindowMinutes.value = automation.auto_start_window_minutes ?? 30;
    autoStartDelaySeconds.value = automation.auto_start_delay_seconds ?? 0;
    autoStopDelaySeconds.value = automation.auto_stop_delay_seconds ?? 0;
    autoStopIdleMinutes.value = automation.auto_stop_idle_minutes ?? 15;
    autoTransitionRetries.value = automation.auto_transition_retries ?? 2;
    autoTransitionBackoffSeconds.value = automation.auto_transition_backoff_seconds ?? 3;
    if (automation.auto_start_time_window) {
      autoStartTimeWindow.value = {
        ...automation.auto_start_time_window,
        days: [...automation.auto_start_time_window.days],
      };
    }
  },
  { immediate: true },
);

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
    if (settings?.streaming) {
      globalKeyEnabled.value = Boolean(settings.streaming.global_key_enabled);
      globalKeySet.value = Boolean(settings.streaming.global_youtube_key_set);
      globalKeyTitleTemplate.value = settings.streaming.title_template || '{name} – LIVE';
    }
    youtubeRtmpUrl.value = settings?.youtube?.rtmp_url ?? '';
    if (settings?.online) {
      onlineSettings.value = settings.online;
      preemptHigherPriority.value = settings.online.preempt_higher_priority ?? true;
      assistFallbackMode.value = settings.online.assist_fallback_mode ?? 'off';
      assistFallbackOfflineMinutes.value = settings.online.assist_fallback_offline_minutes ?? 0;
      idleAllowWhileScreen.value = Boolean(settings.online.idle_allow_while_screen);
      offlineFallbackTarget.value = settings.online.offline_fallback_target ?? '';
      preferredAutoMode.value =
        settings.online.preferred_auto_mode && settings.online.preferred_auto_mode !== 'off'
          ? settings.online.preferred_auto_mode
          : settings.online.auto_switch_preferred
            ? 'takeover'
            : 'off';
    }
    if (settings?.youtube?.broadcast_template) {
      broadcastTemplate.value = settings.youtube.broadcast_template;
    }
    if (settings) {
      syncAutoLiveSnapshot(settings);
    }
    if (ytStatus.connected) {
      void refreshAutomationState(true);
    }
  } catch (err) {
    error.value = errorMessage(err);
  } finally {
    loading.value = false;
  }
}

async function saveGlobalKey(options?: { clearKey?: boolean; enabled?: boolean }): Promise<void> {
  globalKeySaving.value = true;
  try {
    const nextEnabled = options?.enabled ?? globalKeyEnabled.value;
    const trimmedKey = globalKeyInput.value.trim();
    const saved = await api.settings.update({
      streaming: {
        title_template: globalKeyTitleTemplate.value,
        global_key_enabled: nextEnabled,
        ...(options?.clearKey
          ? { global_youtube_key: '' }
          : trimmedKey
            ? { global_youtube_key: trimmedKey }
            : {}),
      },
      youtube: {
        rtmp_url: youtubeRtmpUrl.value.trim(),
      },
    });
    globalKeyEnabled.value = Boolean(saved.streaming.global_key_enabled);
    globalKeySet.value = Boolean(saved.streaming.global_youtube_key_set);
    globalKeyTitleTemplate.value = saved.streaming.title_template;
    youtubeRtmpUrl.value = saved.youtube?.rtmp_url ?? '';
    globalKeyInput.value = '';
    await refreshStreamers().catch(() => undefined);
    pushToast(
      options?.clearKey
        ? 'Globaler YouTube-Key gelöscht.'
        : 'YouTube-Key & Ingest gespeichert.',
      'success',
    );
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    globalKeySaving.value = false;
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

async function saveAutomation(patch: YouTubeAutomationPatch): Promise<void> {
  const current = status.value?.automation;
  if (!current) return;
  automationSaving.value = true;
  try {
    const cooldown = Number.isFinite(metadataCooldownSeconds.value)
      ? Math.max(30, Math.min(3600, Math.round(metadataCooldownSeconds.value)))
      : 120;
    const creditLimit = Number.isFinite(metadataDailyCreditLimit.value)
      ? Math.max(0, Math.min(10000, Math.round(metadataDailyCreditLimit.value)))
      : 2000;
    const nextMetaMode = patch.metadata_update_mode ?? current.metadata_update_mode;
    const automation = await api.youtube.updateAutomation({
      mode: patch.mode ?? current.mode,
      auto_start_mode: patch.auto_start_mode ?? current.auto_start_mode,
      auto_stop_mode: patch.auto_stop_mode ?? current.auto_stop_mode,
      auto_start_window_minutes:
        patch.auto_start_window_minutes ??
        Math.max(1, Math.min(1440, Math.round(autoStartWindowMinutes.value || 30))),
      auto_start_delay_seconds:
        patch.auto_start_delay_seconds ??
        Math.max(0, Math.min(3600, Math.round(autoStartDelaySeconds.value || 0))),
      auto_stop_delay_seconds:
        patch.auto_stop_delay_seconds ??
        Math.max(0, Math.min(3600, Math.round(autoStopDelaySeconds.value || 0))),
      auto_stop_idle_minutes:
        patch.auto_stop_idle_minutes ??
        Math.max(0, Math.min(1440, Math.round(autoStopIdleMinutes.value || 15))),
      auto_transition_retries:
        patch.auto_transition_retries ??
        Math.max(0, Math.min(10, Math.round(autoTransitionRetries.value ?? 2))),
      auto_transition_backoff_seconds:
        patch.auto_transition_backoff_seconds ??
        Math.max(1, Math.min(60, Math.round(autoTransitionBackoffSeconds.value || 3))),
      auto_start_time_window: patch.auto_start_time_window ?? autoStartTimeWindow.value,
      auto_stop_on_window_end:
        patch.auto_stop_on_window_end ?? Boolean(current.auto_stop_on_window_end),
      auto_create_broadcast: patch.auto_create_broadcast ?? Boolean(current.auto_create_broadcast),
      auto_update_metadata: nextMetaMode !== 'off',
      metadata_update_mode: nextMetaMode,
      metadata_time_mode: patch.metadata_time_mode ?? current.metadata_time_mode,
      metadata_preserve_live_on_reconnect:
        patch.metadata_preserve_live_on_reconnect ?? current.metadata_preserve_live_on_reconnect,
      metadata_update_cooldown_seconds: patch.metadata_update_cooldown_seconds ?? cooldown,
      auto_thumbnail: patch.auto_thumbnail ?? current.auto_thumbnail,
      auto_thumbnail_on_switch: patch.auto_thumbnail_on_switch ?? current.auto_thumbnail_on_switch,
      metadata_daily_credit_limit: patch.metadata_daily_credit_limit ?? creditLimit,
      default_privacy: patch.default_privacy ?? current.default_privacy,
      default_dvr: patch.default_dvr ?? current.default_dvr,
    });
    if (status.value) status.value = { ...status.value, automation };
    metadataCooldownSeconds.value = automation.metadata_update_cooldown_seconds;
    metadataDailyCreditLimit.value = automation.metadata_daily_credit_limit;
    void refreshAutoLive(true);
    void refreshAutomationState(true);
    pushToast('YouTube-Automatik gespeichert.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    automationSaving.value = false;
  }
}

async function savePreferredAutoMode(
  mode: PreferredAutoMode,
  preempt?: boolean,
  fallbackMode?: AssistFallbackMode,
  fallbackMinutes?: number,
  idleAllowScreen?: boolean,
  fallbackTarget?: string,
): Promise<void> {
  if (!onlineSettings.value) return;
  preferredSaving.value = true;
  const nextPreempt = preempt ?? preemptHigherPriority.value;
  const nextFallback = fallbackMode ?? assistFallbackMode.value;
  const nextFallbackMin = Math.max(
    0,
    Math.min(1440, Math.round(fallbackMinutes ?? assistFallbackOfflineMinutes.value ?? 0)),
  );
  const nextIdleAllowScreen = idleAllowScreen ?? idleAllowWhileScreen.value;
  const nextFallbackTarget = fallbackTarget ?? offlineFallbackTarget.value;
  try {
    const nextOnline = {
      enabled: mode !== 'off' ? true : onlineSettings.value.enabled,
      provider: onlineSettings.value.provider,
      account_id: onlineSettings.value.account_id,
      source_url: onlineSettings.value.source_url,
      interval: onlineSettings.value.interval,
      auto_switch_preferred: mode === 'takeover',
      preferred_auto_mode: mode,
      preempt_higher_priority: nextPreempt,
      assist_fallback_mode: nextFallback,
      assist_fallback_offline_minutes: nextFallbackMin,
      idle_allow_while_screen: nextIdleAllowScreen,
      offline_fallback_target: nextFallbackTarget,
    };
    const saved = await api.settings.update({ online: nextOnline });
    syncAutoLiveSnapshot(saved);
    onlineSettings.value = saved.online;
    preferredAutoMode.value = mode;
    preemptHigherPriority.value = saved.online.preempt_higher_priority ?? nextPreempt;
    assistFallbackMode.value = saved.online.assist_fallback_mode ?? nextFallback;
    assistFallbackOfflineMinutes.value = saved.online.assist_fallback_offline_minutes ?? nextFallbackMin;
    idleAllowWhileScreen.value = Boolean(saved.online.idle_allow_while_screen);
    offlineFallbackTarget.value = saved.online.offline_fallback_target ?? nextFallbackTarget;
    void refreshAutomationState(true);
    pushToast(
      preempt !== undefined
        ? `Prioritäts-Wechsel ${nextPreempt ? 'aktiviert' : 'deaktiviert'}.`
        : fallbackMode !== undefined || fallbackMinutes !== undefined
          ? 'Assist-Fallback gespeichert.'
          : mode === 'assist'
            ? 'Assist-Modus aktiviert (begleitet aktive Streams ohne Auto-Start/Stop).'
            : mode === 'idle_only'
              ? 'Auto-Start für bevorzugte Streamer (nur bei Idle) aktiviert.'
              : mode === 'takeover'
                ? 'Auto-Übernahme für bevorzugte Streamer aktiviert.'
                : 'Bevorzugter Auto-Start deaktiviert.',
      'success',
    );
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    preferredSaving.value = false;
  }
}

async function saveBroadcastTemplate(): Promise<void> {
  const mode = status.value?.automation.mode ?? 'relay_only';
  templateSaving.value = true;
  try {
    await api.youtube.updateAutomation({
      mode,
      broadcast_template: broadcastTemplate.value,
    });
    pushToast('Titel- & Beschreibungs-Baukasten gespeichert.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    templateSaving.value = false;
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
