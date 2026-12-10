<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, errorMessage } from '@/src/api/client';
import type {
  BroadcastTemplateSettings,
  OnlineSettings,
  YouTubeBroadcast,
  YouTubeBroadcastInput,
  YouTubeStatus,
} from '@/src/api/types';
import { formatDateTime } from '@/src/utils/format';
import { sortStreamersByPriority } from '@/src/utils/sort-streamers';
import { confirmAction } from '@/src/composables/useConfirm';
import { useToast } from '@/src/composables/useToast';
import { useStore } from '@/src/composables/useStore';
import { useAutoLive } from '@/src/composables/useAutoLive';
import AutoLiveControl from '@/src/components/AutoLiveControl.vue';
import YouTubeBroadcastEditor from '@/src/components/YouTubeBroadcastEditor.vue';
import YouTubeLiveChat from '@/src/components/YouTubeLiveChat.vue';
import BroadcastTemplateBuilder from '@/src/components/BroadcastTemplateBuilder.vue';
import ToggleField from '@/src/components/ToggleField.vue';

const { pushToast } = useToast();
const { store, refreshStreamers } = useStore();
const { refreshAutoLive, syncAutoLiveSnapshot } = useAutoLive();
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
const automationMode = ref<'off' | 'relay_only' | 'all'>('relay_only');
const autoStart = ref(true);
const autoStop = ref(true);
const autoCreateBroadcast = ref(false);
const metadataUpdateMode = ref<'on_streamer_change' | 'always_on_start' | 'off'>('on_streamer_change');
const metadataTimeMode = ref<'broadcast_start' | 'switch_time'>('broadcast_start');
const metadataPreserveLiveOnReconnect = ref(true);
const metadataCooldownSeconds = ref(120);
const autoThumbnail = ref(true);
const autoThumbnailOnSwitch = ref(false);
const metadataDailyCreditLimit = ref(2000);
const defaultPrivacy = ref<'public' | 'unlisted' | 'private'>('unlisted');
const defaultDvr = ref(true);

const onlineSettings = ref<OnlineSettings | null>(null);
const preferredAutoMode = ref<'off' | 'idle_only' | 'takeover'>('off');
const preemptHigherPriority = ref(true);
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
const globalKeySaving = ref(false);

const BROADCAST_STATUS: Record<string, { label: string; tone: string }> = {
  live: { label: 'Live', tone: 'tone-success' },
  testing: { label: 'Test', tone: 'tone-info' },
  ready: { label: 'Bereit', tone: 'tone-success' },
  created: { label: 'Geplant', tone: 'tone-neutral' },
  complete: { label: 'Beendet', tone: 'tone-neutral' },
  revoked: { label: 'Widerrufen', tone: 'tone-danger' },
};

const PRIVACY_LABELS: Record<string, string> = {
  public: 'Öffentlich',
  unlisted: 'Nicht gelistet',
  private: 'Privat',
};

const STREAM_STATUS_LABELS: Record<string, string> = {
  active: 'Aktiv',
  ready: 'Bereit',
  inactive: 'Inaktiv',
  created: 'Neu',
  error: 'Fehler',
};

const HEALTH_LABELS: Record<string, string> = {
  good: 'gut',
  ok: 'ok',
  bad: 'schlecht',
  noData: 'keine Daten',
};

function broadcastStatusLabel(value: string): string {
  return BROADCAST_STATUS[value]?.label ?? value;
}

function broadcastTone(value: string): string {
  return BROADCAST_STATUS[value]?.tone ?? 'tone-neutral';
}

function privacyLabel(value: string): string {
  return PRIVACY_LABELS[value] ?? value;
}

function streamLabel(broadcast: YouTubeBroadcast): string {
  if (!broadcast.bound_stream_id) return 'Nicht zugeordnet';
  const parts = [STREAM_STATUS_LABELS[broadcast.stream_status ?? ''] ?? broadcast.stream_status ?? '–'];
  const health = broadcast.stream_health ? HEALTH_LABELS[broadcast.stream_health] : '';
  if (health) parts.push(health);
  return parts.join(' · ');
}

const CALLBACK_ERRORS: Record<string, string> = {
  cancelled: 'Die Verbindung wurde abgebrochen.',
  state_invalid: 'Die Anmelde-Sitzung ist abgelaufen. Bitte erneut verbinden.',
  exchange_failed: 'Google hat die Anmeldung abgelehnt. Bitte erneut versuchen.',
  not_configured: 'Google-Client-ID oder Client-Secret fehlen in der Konfiguration.',
};

const connected = computed(() => status.value?.connected ?? false);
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
    automationMode.value = automation.mode;
    autoStart.value = automation.auto_start;
    autoStop.value = automation.auto_stop;
    autoCreateBroadcast.value = Boolean(automation.auto_create_broadcast);
    metadataUpdateMode.value =
      automation.metadata_update_mode ??
      (automation.auto_update_metadata === false ? 'off' : 'on_streamer_change');
    metadataTimeMode.value = automation.metadata_time_mode ?? 'broadcast_start';
    metadataPreserveLiveOnReconnect.value = automation.metadata_preserve_live_on_reconnect ?? true;
    metadataCooldownSeconds.value = automation.metadata_update_cooldown_seconds ?? 120;
    autoThumbnail.value = automation.auto_thumbnail ?? true;
    autoThumbnailOnSwitch.value = automation.auto_thumbnail_on_switch ?? false;
    metadataDailyCreditLimit.value = automation.metadata_daily_credit_limit ?? 2000;
    defaultPrivacy.value = automation.default_privacy ?? 'unlisted';
    defaultDvr.value = automation.default_dvr ?? true;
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
    if (settings?.online) {
      onlineSettings.value = settings.online;
      preemptHigherPriority.value = settings.online.preempt_higher_priority ?? true;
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
    });
    globalKeyEnabled.value = Boolean(saved.streaming.global_key_enabled);
    globalKeySet.value = Boolean(saved.streaming.global_youtube_key_set);
    globalKeyTitleTemplate.value = saved.streaming.title_template;
    globalKeyInput.value = '';
    await refreshStreamers().catch(() => undefined);
    pushToast(
      options?.clearKey
        ? 'Globaler YouTube-Key gelöscht.'
        : 'Globaler YouTube-Stream-Key gespeichert.',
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

async function saveAutomation(patch: {
  mode?: 'off' | 'relay_only' | 'all';
  auto_start?: boolean;
  auto_stop?: boolean;
  auto_create_broadcast?: boolean;
  metadata_update_mode?: 'on_streamer_change' | 'always_on_start' | 'off';
  metadata_time_mode?: 'broadcast_start' | 'switch_time';
  metadata_preserve_live_on_reconnect?: boolean;
  metadata_update_cooldown_seconds?: number;
  auto_thumbnail?: boolean;
  auto_thumbnail_on_switch?: boolean;
  metadata_daily_credit_limit?: number;
  default_privacy?: 'public' | 'unlisted' | 'private';
  default_dvr?: boolean;
}): Promise<void> {
  automationSaving.value = true;
  try {
    const cooldown = Number.isFinite(metadataCooldownSeconds.value)
      ? Math.max(30, Math.min(3600, Math.round(metadataCooldownSeconds.value)))
      : 120;
    const creditLimit = Number.isFinite(metadataDailyCreditLimit.value)
      ? Math.max(0, Math.min(10000, Math.round(metadataDailyCreditLimit.value)))
      : 2000;
    const nextMetaMode = patch.metadata_update_mode ?? metadataUpdateMode.value;
    const automation = await api.youtube.updateAutomation({
      mode: patch.mode ?? automationMode.value,
      auto_start: patch.auto_start ?? autoStart.value,
      auto_stop: patch.auto_stop ?? autoStop.value,
      auto_create_broadcast: patch.auto_create_broadcast ?? autoCreateBroadcast.value,
      auto_update_metadata: nextMetaMode !== 'off',
      metadata_update_mode: nextMetaMode,
      metadata_time_mode: patch.metadata_time_mode ?? metadataTimeMode.value,
      metadata_preserve_live_on_reconnect:
        patch.metadata_preserve_live_on_reconnect ?? metadataPreserveLiveOnReconnect.value,
      metadata_update_cooldown_seconds:
        patch.metadata_update_cooldown_seconds ?? cooldown,
      auto_thumbnail: patch.auto_thumbnail ?? autoThumbnail.value,
      auto_thumbnail_on_switch: patch.auto_thumbnail_on_switch ?? autoThumbnailOnSwitch.value,
      metadata_daily_credit_limit: patch.metadata_daily_credit_limit ?? creditLimit,
      default_privacy: patch.default_privacy ?? defaultPrivacy.value,
      default_dvr: patch.default_dvr ?? defaultDvr.value,
    });
    if (status.value) status.value = { ...status.value, automation };
    automationMode.value = automation.mode;
    autoStart.value = automation.auto_start;
    autoStop.value = automation.auto_stop;
    autoCreateBroadcast.value = Boolean(automation.auto_create_broadcast);
    metadataUpdateMode.value = automation.metadata_update_mode;
    metadataTimeMode.value = automation.metadata_time_mode;
    metadataPreserveLiveOnReconnect.value = automation.metadata_preserve_live_on_reconnect;
    metadataCooldownSeconds.value = automation.metadata_update_cooldown_seconds;
    autoThumbnail.value = automation.auto_thumbnail;
    autoThumbnailOnSwitch.value = automation.auto_thumbnail_on_switch;
    metadataDailyCreditLimit.value = automation.metadata_daily_credit_limit;
    defaultPrivacy.value = automation.default_privacy;
    defaultDvr.value = automation.default_dvr;
    void refreshAutoLive(true);
    pushToast('YouTube-Automatik gespeichert.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    automationSaving.value = false;
  }
}

async function savePreferredAutoMode(
  mode: 'off' | 'idle_only' | 'takeover',
  preempt?: boolean,
): Promise<void> {
  if (!onlineSettings.value) return;
  preferredSaving.value = true;
  const nextPreempt = preempt ?? preemptHigherPriority.value;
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
    };
    const saved = await api.settings.update({ online: nextOnline });
    syncAutoLiveSnapshot(saved);
    onlineSettings.value = saved.online;
    preferredAutoMode.value = mode;
    preemptHigherPriority.value = saved.online.preempt_higher_priority ?? nextPreempt;
    pushToast(
      preempt !== undefined
        ? `Prioritäts-Wechsel ${nextPreempt ? 'aktiviert' : 'deaktiviert'}.`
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
  templateSaving.value = true;
  try {
    await api.youtube.updateAutomation({
      mode: automationMode.value,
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
        <h1>YouTube</h1>
      </div>
      <div class="page-actions">
        <button
          v-if="status?.connected"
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
      <section v-if="!status.configured" class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Google-Client fehlt</h2>
            <p class="card-sub">Ohne Client ist keine Verbindung möglich.</p>
          </div>
          <span class="badge tone-warning">Nicht konfiguriert</span>
        </div>
        <div class="stack">
          <p class="muted">
            Trage in <code>.env</code> <code>GOOGLE_CLIENT_ID</code>,
            <code>GOOGLE_CLIENT_SECRET</code> und <code>GOOGLE_REDIRECT_URI</code> ein und starte
            RELAY neu. Die Redirect-URI muss im Google-Client exakt hinterlegt sein.
          </p>
        </div>
      </section>

      <section v-else class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Verbindung</h2>
            <p class="card-sub">Ein Konto pro Instanz.</p>
          </div>
          <span class="badge" :class="connected ? 'tone-success' : 'tone-neutral'">
            {{ connected ? 'Verbunden' : 'Nicht verbunden' }}
          </span>
        </div>

        <dl v-if="connected" class="settings-summary">
          <div>
            <dt>Kanal</dt>
            <dd>{{ accountLabel }}</dd>
          </div>
          <div v-if="status.account.channel_id">
            <dt>Kanal-ID</dt>
            <dd class="mono">{{ status.account.channel_id }}</dd>
          </div>
          <div>
            <dt>Verbunden seit</dt>
            <dd>{{ formatDateTime(status.connected_at) }}</dd>
          </div>
          <div>
            <dt>Zugriff gültig bis</dt>
            <dd>{{ formatDateTime(status.expires_at) }}</dd>
          </div>
          <div>
            <dt>Berechtigungen</dt>
            <dd class="mono small">{{ status.scopes.join(' ') || '–' }}</dd>
          </div>
        </dl>

        <p v-else class="muted">
          Konto des YouTube-Kanals verbinden. Der Zugriff lässt sich jederzeit widerrufen.
        </p>

        <div class="live-preview-actions">
          <button
            v-if="!connected"
            type="button"
            class="btn btn-primary"
            :disabled="connecting"
            @click="connect"
          >
            <span v-if="connecting" class="spinner" aria-hidden="true"></span>
            Konto verbinden
          </button>
          <button
            v-else
            type="button"
            class="btn btn-ghost"
            :disabled="disconnecting"
            @click="disconnect"
          >
            <span v-if="disconnecting" class="spinner" aria-hidden="true"></span>
            Verbindung trennen
          </button>
          <button v-if="connected" type="button" class="btn btn-ghost" @click="connect">
            Erneut verbinden
          </button>
        </div>
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Globaler YouTube-Stream-Key</h2>
            <p class="card-sub">
              Überschreibt bei Aktivierung alle individuellen Streamer-Keys mit einem zentralen
              Ingest-Key.
            </p>
          </div>
          <span
            class="badge"
            :class="
              globalKeyEnabled && globalKeySet
                ? 'tone-success'
                : globalKeySet
                  ? 'tone-info'
                  : 'tone-neutral'
            "
          >
            {{
              globalKeyEnabled && globalKeySet
                ? 'Override aktiv'
                : globalKeySet
                  ? 'Fallback-Key gesetzt'
                  : 'Aus'
            }}
          </span>
        </div>
        <div class="settings-grid">
          <ToggleField
            :model-value="globalKeyEnabled"
            label="Globalen Stream-Key verwenden"
            description="Alle Streamer senden auf den globalen YouTube-Key."
            :disabled="globalKeySaving"
            @update:model-value="
              globalKeyEnabled = $event;
              saveGlobalKey({ enabled: $event });
            "
          />
          <div class="field">
            <label for="yt-global-stream-key">Stream-Key</label>
            <div class="input-badge-row">
              <input
                id="yt-global-stream-key"
                v-model="globalKeyInput"
                type="password"
                maxlength="300"
                autocomplete="new-password"
                :placeholder="
                  globalKeySet
                    ? 'Gespeichert – zum Ändern neuen Key eingeben'
                    : 'xxxx-xxxx-xxxx-xxxx-xxxx'
                "
                :disabled="globalKeySaving"
                @keydown.enter.prevent="globalKeyInput.trim() && saveGlobalKey()"
              />
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                :disabled="globalKeySaving || !globalKeyInput.trim()"
                @click="saveGlobalKey()"
              >
                <span v-if="globalKeySaving" class="spinner" aria-hidden="true"></span>
                Key speichern
              </button>
              <button
                v-if="globalKeySet"
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="globalKeySaving"
                @click="saveGlobalKey({ clearKey: true })"
              >
                Löschen
              </button>
            </div>
            <p class="field-hint">
              Ist der Schalter aktiv, überschreibt dieser Key jeden individuellen Streamer-Key. Ist
              er deaktiviert, dient der Key als Fallback für Streamer ohne eigenen Key.
            </p>
          </div>
        </div>
      </section>

      <section v-if="connected" class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Automatik &amp; Auto-Live</h2>
          </div>
          <div class="row-actions">
            <AutoLiveControl />
            <span
              class="badge"
              :class="
                automationMode === 'off'
                  ? 'tone-muted'
                  : preferredAutoMode !== 'off' && autoCreateBroadcast
                    ? 'tone-info'
                    : 'tone-success'
              "
            >
              {{
                automationMode === 'off'
                  ? 'Aus'
                  : preferredAutoMode === 'idle_only' && autoCreateBroadcast
                    ? 'Auto-Live (Idle)'
                    : automationMode === 'all'
                      ? 'Alle'
                      : 'Nur RELAY'
              }}
            </span>
          </div>
        </div>
        <div class="settings-grid">
          <div class="field">
            <label for="yt-preferred-mode">Bevorzugte Streamer Auto-Start</label>
            <select
              id="yt-preferred-mode"
              v-model="preferredAutoMode"
              :disabled="preferredSaving || !onlineSettings"
              @change="savePreferredAutoMode(preferredAutoMode)"
            >
              <option value="off">Aus – nur manuell starten</option>
              <option value="idle_only">Nur starten, wenn kein Stream läuft (Idle-Only)</option>
              <option value="takeover">Laufenden Stream übernehmen (Takeover)</option>
            </select>
            <p class="field-hint">
              „Idle-Only“ überwacht bevorzugte Streamer und startet sie nur bei reinem Idle.
            </p>
          </div>
          <div class="field">
            <label for="yt-automation-mode">Broadcast-Modus</label>
            <select
              id="yt-automation-mode"
              v-model="automationMode"
              :disabled="automationSaving"
              @change="saveAutomation({ mode: automationMode })"
            >
              <option value="off">Aus – nur manuell</option>
              <option value="relay_only">Nur RELAY-Broadcasts (empfohlen)</option>
              <option value="all">Alle Broadcasts am Ingest</option>
            </select>
            <p class="field-hint">
              „Alle" umfasst auch in YouTube Studio erzeugte Broadcasts (Quick Live).
            </p>
          </div>
          <ToggleField
            :model-value="autoCreateBroadcast"
            label="YouTube-Live automatisch erstellen"
            description="Legt beim Streamstart einen Broadcast an, falls noch keiner existiert."
            :disabled="automationSaving || automationMode === 'off'"
            @update:model-value="saveAutomation({ auto_create_broadcast: $event })"
          />
          <ToggleField
            :model-value="autoStart"
            label="Automatisch live schalten"
            description="Nach dem Sink-Start."
            :disabled="automationSaving || automationMode === 'off'"
            @update:model-value="saveAutomation({ auto_start: $event })"
          />
          <ToggleField
            :model-value="autoStop"
            label="Automatisch beenden"
            description="Nach Offline-Pause (pause.max_minutes) bzw. Stop."
            :disabled="automationSaving || automationMode === 'off'"
            @update:model-value="saveAutomation({ auto_stop: $event })"
          />
          <ToggleField
            :model-value="preemptHigherPriority"
            label="Höhere Priorität übernimmt"
            description="Laufenden Auto-Live wechseln, wenn ein bevorzugter Streamer mit kleinerer Prio-Zahl online geht."
            :disabled="preferredSaving || !onlineSettings || preferredAutoMode === 'off'"
            @update:model-value="savePreferredAutoMode(preferredAutoMode, $event)"
          />
          <div class="field">
            <label for="yt-meta-update-mode">Titel-Update-Verhalten</label>
            <select
              id="yt-meta-update-mode"
              v-model="metadataUpdateMode"
              :disabled="automationSaving || automationMode === 'off'"
              @change="saveAutomation({ metadata_update_mode: metadataUpdateMode })"
            >
              <option value="on_streamer_change">Nur bei echtem Streamer-Wechsel (empfohlen)</option>
              <option value="always_on_start">Bei jedem Stream-Start &amp; Wechsel</option>
              <option value="off">Aus – Titel nie automatisch ändern</option>
            </select>
            <p class="field-hint">
              „Nur bei echtem Streamer-Wechsel“ ignoriert Reconnects, Pausen und Dienst-Neustarts desselben Streamers (0 Credits).
            </p>
          </div>
          <div class="field">
            <label for="yt-meta-time-mode">Uhrzeit / Datum ({time}, {date})</label>
            <select
              id="yt-meta-time-mode"
              v-model="metadataTimeMode"
              :disabled="automationSaving || automationMode === 'off' || metadataUpdateMode === 'off'"
              @change="saveAutomation({ metadata_time_mode: metadataTimeMode })"
            >
              <option value="broadcast_start">Auf Broadcast-Startzeit einfrieren (kein Uhrzeit-Sprung)</option>
              <option value="switch_time">Aktuelle Uhrzeit bei echtem Wechsel setzen</option>
            </select>
            <p class="field-hint">
              Verhindert, dass bestehende Titel/Beschreibungen nachträglich auf eine neue Uhrzeit umgeschrieben werden.
            </p>
          </div>
          <ToggleField
            :model-value="metadataPreserveLiveOnReconnect"
            label="Laufenden Stream bei Reconnect schützen"
            description="Lässt Titel &amp; Beschreibung eines bereits laufenden YouTube-Lives beim Reconnect/Restart unberührt."
            :disabled="automationSaving || automationMode === 'off' || metadataUpdateMode === 'off'"
            @update:model-value="saveAutomation({ metadata_preserve_live_on_reconnect: $event })"
          />
          <ToggleField
            :model-value="autoThumbnail"
            label="AUTOLIVE-Thumbnail generieren"
            description="Rendert automatisch ein 1280×720 AUTOLIVE-Slate beim Broadcast-Start."
            :disabled="automationSaving || automationMode === 'off'"
            @update:model-value="saveAutomation({ auto_thumbnail: $event })"
          />
          <ToggleField
            :model-value="autoThumbnailOnSwitch"
            label="Thumbnail bei Wechsel aktualisieren"
            description="Erneuert auch beim Streamer-Wechsel das AUTOLIVE-Thumbnail (+50 Credits)."
            :disabled="automationSaving || automationMode === 'off' || !autoThumbnail"
            @update:model-value="saveAutomation({ auto_thumbnail_on_switch: $event })"
          />
          <div class="field">
            <label for="yt-default-privacy">Standard-Sichtbarkeit (Auto-Create)</label>
            <select
              id="yt-default-privacy"
              v-model="defaultPrivacy"
              :disabled="automationSaving || automationMode === 'off'"
              @change="saveAutomation({ default_privacy: defaultPrivacy })"
            >
              <option value="unlisted">Nicht gelistet</option>
              <option value="public">Öffentlich</option>
              <option value="private">Privat</option>
            </select>
          </div>
          <div class="field">
            <label for="yt-metadata-cooldown">Update-Cooldown (Sekunden)</label>
            <input
              id="yt-metadata-cooldown"
              v-model.number="metadataCooldownSeconds"
              type="number"
              min="30"
              max="3600"
              :disabled="automationSaving || automationMode === 'off'"
              @change="saveAutomation({ metadata_update_cooldown_seconds: metadataCooldownSeconds })"
            />
            <p class="field-hint">
              Mindestabstand zwischen automatischen Titel-Updates (spart API-Credits).
            </p>
          </div>
          <div class="field">
            <label for="yt-credit-limit">Auto-Update Credit-Limit / Tag</label>
            <input
              id="yt-credit-limit"
              v-model.number="metadataDailyCreditLimit"
              type="number"
              min="0"
              max="10000"
              step="50"
              :disabled="automationSaving || automationMode === 'off'"
              @change="saveAutomation({ metadata_daily_credit_limit: metadataDailyCreditLimit })"
            />
            <p class="field-hint">
              Begrenzt Hintergrund-Updates (z. B. 2000 von 10000 Tages-Credits, 0 = unbegrenzt).
              <template v-if="status?.automation.quota">
                <br />
                Heute geschätzt:
                <strong>{{ status.automation.quota.auto_update_used_today }}</strong>
                / {{ status.automation.quota.auto_update_daily_limit || '∞' }} Auto-Credits
                (Gesamt: {{ status.automation.quota.used_today }} / {{ status.automation.quota.daily_quota_limit }}).
              </template>
            </p>
          </div>
        </div>
        <p class="field-hint">
          „Nur RELAY" lässt Studio- und Quick-Live-Broadcasts unberührt. Bei Offline-Abbruch wartet RELAY die konfigurierte Pause (<code>pause.max_minutes</code>) ab, bevor der Broadcast beendet wird.
        </p>
      </section>

      <section v-if="connected" class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Titel &amp; Beschreibung (Baukasten)</h2>
            <p class="card-sub">
              Modulare Bausteine für automatisch erstellte YouTube-Lives (inkl. Live-Vorschau).
            </p>
          </div>
        </div>
        <BroadcastTemplateBuilder
          v-model="broadcastTemplate"
          :streamers="store.streamers"
          :saving="templateSaving"
          @save="saveBroadcastTemplate"
        />
      </section>

      <section class="card">
        <div class="card-head">
          <div>
            <h2 class="card-title">Broadcasts</h2>
          </div>
          <span class="badge tone-neutral">
            {{ broadcastsLoading && broadcasts.length === 0 ? 'Lädt…' : `${broadcasts.length} Einträge` }}
          </span>
        </div>

        <div v-if="broadcastsError" class="alert alert-error" role="alert">
          {{ broadcastsError }}
        </div>

        <div v-else-if="broadcastsLoading && broadcasts.length === 0" class="empty">
          <span class="spinner spinner-lg" aria-hidden="true"></span>
          <p>Broadcasts werden geladen…</p>
        </div>

        <div v-else-if="broadcasts.length === 0" class="empty">
          <p>Keine Broadcasts gefunden.</p>
        </div>

        <div v-else class="table-wrap">
          <table class="data-table" role="table">
            <caption class="sr-only">YouTube-Broadcasts des verbundenen Kanals</caption>
            <thead>
              <tr role="row">
                <th scope="col" role="columnheader">Vorschau</th>
                <th scope="col" role="columnheader">Titel</th>
                <th scope="col" role="columnheader">Status</th>
                <th scope="col" role="columnheader">Sichtbarkeit</th>
                <th scope="col" role="columnheader">Geplant</th>
                <th scope="col" role="columnheader">Gebundener Ingest</th>
                <th scope="col" role="columnheader">Aktionen</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="broadcast in broadcasts" :key="broadcast.id" role="row">
                <td data-label="Vorschau" role="cell">
                  <div
                    class="broadcast-thumb-box"
                    tabindex="0"
                    role="button"
                    :aria-label="`Thumbnail für ${broadcast.title} ändern`"
                    :title="broadcast.thumbnail_url ? 'Klicken zum Ändern des Thumbnails' : 'Klicken zum Hochladen eines Thumbnails'"
                    @click="triggerThumbnailUpload(broadcast)"
                    @keydown.enter.prevent="triggerThumbnailUpload(broadcast)"
                    @keydown.space.prevent="triggerThumbnailUpload(broadcast)"
                  >
                    <img
                      v-if="broadcast.thumbnail_url"
                      :src="broadcast.thumbnail_url"
                      :alt="`Thumbnail für ${broadcast.title}`"
                      class="broadcast-thumb-img"
                    />
                    <div v-else class="broadcast-thumb-empty">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
                        <circle cx="8.5" cy="8.5" r="1.5"/>
                        <polyline points="21 15 16 10 5 21"/>
                      </svg>
                      <span>Upload</span>
                    </div>
                    <span v-if="uploadingThumbnailId === broadcast.id" class="thumb-upload-overlay">
                      <span class="spinner spinner-sm" aria-hidden="true"></span>
                    </span>
                  </div>
                </td>
                <td data-label="Titel" role="cell">
                  <a :href="broadcast.watch_url" target="_blank" rel="noopener noreferrer">
                    {{ broadcast.title || broadcast.id }}
                  </a>
                  <span
                    class="badge badge-xs"
                    :class="broadcast.relay_managed ? 'tone-success' : 'tone-muted'"
                    :title="
                      broadcast.relay_managed
                        ? 'Von RELAY angelegt – Automatik erlaubt'
                        : 'In YouTube Studio/Quick Live angelegt – RELAY fasst ihn nicht automatisch an'
                    "
                  >
                    {{ broadcast.relay_managed ? 'RELAY' : 'Extern' }}
                  </span>
                  <br />
                  <small class="mono">{{ broadcast.id }}</small>
                </td>
                <td data-label="Status" role="cell">
                  <span class="badge" :class="broadcastTone(broadcast.status)">
                    {{ broadcastStatusLabel(broadcast.status) }}
                  </span>
                </td>
                <td data-label="Sichtbarkeit" role="cell">{{ privacyLabel(broadcast.privacy) }}</td>
                <td data-label="Geplant" role="cell">
                  {{ formatDateTime(broadcast.scheduled_start) }}
                </td>
                <td data-label="Gebundener Ingest" role="cell">{{ streamLabel(broadcast) }}</td>
                <td data-label="Aktionen" role="cell">
                  <div class="row-actions">
                    <button
                      v-if="['created', 'ready'].includes(broadcast.status)"
                      type="button"
                      class="btn btn-ghost btn-xs"
                      title="An den aktiven RELAY-Ingest binden"
                      :disabled="actingId !== null"
                      @click="assignToRelay(broadcast)"
                    >
                      Ingest
                    </button>
                    <button
                      v-if="['created', 'ready', 'testing'].includes(broadcast.status)"
                      type="button"
                      class="btn btn-ghost btn-xs"
                      :disabled="actingId !== null"
                      @click="startBroadcast(broadcast)"
                    >
                      <span
                        v-if="actingId === broadcast.id"
                        class="spinner"
                        aria-hidden="true"
                      ></span>
                      Live
                    </button>
                    <button
                      v-if="['live', 'testing'].includes(broadcast.status)"
                      type="button"
                      class="btn btn-ghost btn-xs"
                      :disabled="actingId !== null"
                      @click="completeBroadcast(broadcast)"
                    >
                      Beenden
                    </button>
                    <button
                      v-if="broadcast.privacy !== 'public' && broadcast.status !== 'complete'"
                      type="button"
                      class="btn btn-ghost btn-xs"
                      :disabled="actingId !== null"
                      @click="publishBroadcast(broadcast)"
                    >
                      Veröffentlichen
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs"
                      title="Vorschaubild (Thumbnail) hochladen"
                      :disabled="actingId !== null || uploadingThumbnailId !== null"
                      @click="triggerThumbnailUpload(broadcast)"
                    >
                      <span
                        v-if="uploadingThumbnailId === broadcast.id"
                        class="spinner"
                        aria-hidden="true"
                      ></span>
                      Thumbnail
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs"
                      title="AUTOLIVE-Slate-Thumbnail automatisch erzeugen und hochladen"
                      :disabled="actingId !== null || uploadingThumbnailId !== null"
                      @click="applyAutoSlateThumbnail(broadcast)"
                    >
                      AUTOLIVE-Slate
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs"
                      :disabled="actingId !== null"
                      @click="openEdit(broadcast)"
                    >
                      Bearbeiten
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs"
                      :disabled="actingId !== null"
                      @click="removeBroadcast(broadcast)"
                    >
                      Löschen
                    </button>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
          <p v-if="broadcastsFetchedAt" class="muted small">
            Stand {{ formatDateTime(broadcastsFetchedAt) }} · wird 20 s zwischengespeichert
          </p>
        </div>
      </section>

      <YouTubeLiveChat :broadcasts="broadcasts" />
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

<style scoped>
.broadcast-thumb-box {
  width: 72px;
  height: 40px;
  border-radius: var(--radius-sm, 3px);
  overflow: hidden;
  position: relative;
  background: var(--surface-3);
  border: 1px solid var(--border);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.broadcast-thumb-box:hover,
.broadcast-thumb-box:focus-visible {
  border-color: var(--accent);
  outline: none;
}
.broadcast-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.broadcast-thumb-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: 8px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
}
.thumb-upload-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
