import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  PreferredAutoMode,
  Settings,
  StatusPayload,
  YouTubeAutomationHistoryEntry,
  YouTubeAutomationRuntimeState,
} from '@/src/api/types';
import { pushToast } from '@/src/composables/useToast';

const settingsSnapshot = ref<Settings | null>(null);
const automationState = ref<YouTubeAutomationRuntimeState | null>(null);
const statusAutoLive = ref<NonNullable<StatusPayload['autolive']> | null>(null);
const autoLiveSaving = ref(false);
const autoLiveLoading = ref(false);
const assistTransitioning = ref(false);
let inflightLoad: Promise<Settings | null> | null = null;
let inflightStateLoad: Promise<YouTubeAutomationRuntimeState | null> | null = null;

export function syncAutoLiveSnapshot(next: Settings): void {
  settingsSnapshot.value = next;
}

export function clearAutoLiveSnapshot(): void {
  settingsSnapshot.value = null;
  automationState.value = null;
  statusAutoLive.value = null;
}

export function applyStatusAutoLivePush(next: StatusPayload['autolive']): void {
  if (!next) return;
  const prev = statusAutoLive.value;
  statusAutoLive.value = next;
  if (
    prev &&
    (prev.configured_mode !== next.configured_mode ||
      prev.effective_mode !== next.effective_mode ||
      prev.active !== next.active ||
      prev.partial !== next.partial)
  ) {
    void refreshAutoLive(true);
    void refreshAutomationState(true);
  }
}

export function applyAutomationPush(payload: {
  event?: YouTubeAutomationHistoryEntry;
  state?: YouTubeAutomationRuntimeState;
}): void {
  if (payload.state) {
    automationState.value = payload.state;
  }
  const ev = payload.event;
  if (!ev) return;
  switch (ev.kind) {
    case 'broadcast_created':
      pushToast(ev.message, 'info');
      break;
    case 'transition_live':
      pushToast(ev.message, 'success');
      break;
    case 'transition_complete':
      pushToast(ev.message, 'info');
      break;
    case 'transition_failed':
      pushToast(ev.message, 'error');
      break;
    case 'metadata_updated':
      if (ev.reason === 'assist_metadata_sync') {
        pushToast(ev.message, 'info');
      }
      break;
    case 'assist_hint':
      pushToast(ev.message, 'info');
      break;
    default:
      break;
  }
}

export async function refreshAutoLive(force = false): Promise<Settings | null> {
  if (!force && settingsSnapshot.value) return settingsSnapshot.value;
  if (inflightLoad) return inflightLoad;
  autoLiveLoading.value = true;
  inflightLoad = api.settings
    .get()
    .then((data) => {
      settingsSnapshot.value = data;
      return data;
    })
    .catch(() => null)
    .finally(() => {
      autoLiveLoading.value = false;
      inflightLoad = null;
    });
  return inflightLoad;
}

export async function refreshAutomationState(
  force = false,
): Promise<YouTubeAutomationRuntimeState | null> {
  if (!force && automationState.value) return automationState.value;
  if (inflightStateLoad) return inflightStateLoad;
  inflightStateLoad = api.youtube
    .automationState()
    .then((data) => {
      automationState.value = data;
      return data;
    })
    .catch(() => null)
    .finally(() => {
      inflightStateLoad = null;
    });
  return inflightStateLoad;
}

function normalizeMode(raw: unknown): PreferredAutoMode {
  if (raw === 'assist' || raw === 'semi' || raw === 'full') return raw;
  if (raw === 'idle_only') return 'semi';
  if (raw === 'takeover') return 'full';
  return 'off';
}

export function useAutoLive() {
  const preferredMode = computed<PreferredAutoMode>(() => {
    const s = settingsSnapshot.value;
    if (!s) return normalizeMode(statusAutoLive.value?.configured_mode);
    const normalized = normalizeMode(s.online.preferred_auto_mode);
    if (normalized !== 'off') return normalized;
    return s.online.auto_switch_preferred ? 'semi' : 'off';
  });

  const isAssistMode = computed<boolean>(() => {
    const s = settingsSnapshot.value;
    if (!s) return false;
    return Boolean(s.online.enabled && preferredMode.value === 'assist');
  });

  const assistFallbackLabel = computed<string | null>(() => null);

  const autoLiveActive = computed<boolean>(() => {
    if (statusAutoLive.value) return statusAutoLive.value.active;
    const s = settingsSnapshot.value;
    if (!s) return false;
    return Boolean(s.online.enabled && preferredMode.value !== 'off');
  });

  const autoLivePartial = computed<boolean>(() => {
    if (statusAutoLive.value) return statusAutoLive.value.partial;
    const s = settingsSnapshot.value;
    if (!s || autoLiveActive.value) return false;
    return Boolean(!s.online.enabled && preferredMode.value !== 'off');
  });

  const autoLiveModeBadge = computed<string>(() => {
    if (!settingsSnapshot.value) return '…';
    if (!autoLiveActive.value) return autoLivePartial.value ? 'TEILWEISE' : 'AUS';
    if (preferredMode.value === 'assist') return 'ASSIST';
    if (preferredMode.value === 'semi') return 'HALB';
    return 'VOLL';
  });

  const autoLiveReady = computed(() => settingsSnapshot.value !== null);

  async function setAutoLiveMode(nextPreferredMode: PreferredAutoMode): Promise<boolean> {
    if (autoLiveSaving.value) return false;
    autoLiveSaving.value = true;
    try {
      const res = await api.youtube.setAutoLiveMode(nextPreferredMode);
      settingsSnapshot.value = res.settings;
      automationState.value = res.state;
      const msg =
        nextPreferredMode === 'assist'
          ? 'AUTOLIVE (Assist) aktiviert: Wechselt automatisch & aktualisiert YouTube-Metadaten (kein Auto-Start/Stop).'
          : nextPreferredMode === 'semi'
            ? 'AUTOLIVE (Halbautomatisch) aktiviert: Startet bei Leerlauf, wechselt nach Prio & pflegt YouTube-Metadaten.'
            : nextPreferredMode === 'full'
              ? 'AUTOLIVE (Vollautomatisch) aktiviert: Startet, wechselt, pflegt YouTube & beendet bei Offline-Ende.'
              : 'AUTOLIVE ausgeschaltet (laufender Stream läuft manuell weiter).';
      pushToast(
        res.switched_monitor_provider
          ? `${msg} Online-Monitor wurde auf TokTracker mit TikTok-Fallback umgestellt.`
          : msg,
        'success',
      );
      return true;
    } catch (err) {
      pushToast(errorMessage(err), 'error');
      return false;
    } finally {
      autoLiveSaving.value = false;
    }
  }

  async function setAutoLiveEnabled(enable: boolean): Promise<boolean> {
    const nextPreferredMode: PreferredAutoMode = enable
      ? preferredMode.value !== 'off'
        ? preferredMode.value
        : 'semi'
      : 'off';
    return setAutoLiveMode(nextPreferredMode);
  }

  async function recheckAutoLive(): Promise<void> {
    try {
      automationState.value = await api.youtube.recheckAutomation();
      pushToast('AutoLive-Prüfung angestoßen.', 'info');
    } catch (err) {
      pushToast(errorMessage(err), 'error');
    }
  }

  async function clearAutoLiveCooldown(streamerId?: string): Promise<void> {
    try {
      automationState.value = await api.youtube.clearCooldown(streamerId);
      pushToast('AutoLive-Sperre aufgehoben.', 'success');
    } catch (err) {
      pushToast(errorMessage(err), 'error');
    }
  }

  async function syncYouTubeMetadataNow(uploadThumbnail = false): Promise<void> {
    try {
      const res = await api.youtube.syncMetadata({ upload_thumbnail: uploadThumbnail });
      void refreshAutomationState(true);
      pushToast(
        res.title
          ? `YouTube-Metadaten synchronisiert („${res.title}“).`
          : 'YouTube-Metadaten synchronisiert.',
        'success',
      );
    } catch (err) {
      pushToast(errorMessage(err), 'error');
    }
  }

  async function goLiveFromAssistHint(broadcastId: string): Promise<boolean> {
    if (assistTransitioning.value) return false;
    assistTransitioning.value = true;
    try {
      await api.youtube.transitionBroadcast(broadcastId, 'live');
      await refreshAutomationState(true);
      pushToast('Broadcast wurde auf LIVE geschaltet.', 'success');
      return true;
    } catch (err) {
      pushToast(errorMessage(err), 'error');
      return false;
    } finally {
      assistTransitioning.value = false;
    }
  }

  return {
    settingsSnapshot,
    automationState,
    statusAutoLive,
    autoLiveReady,
    autoLiveSaving,
    autoLiveLoading,
    assistTransitioning,
    autoLiveActive,
    autoLivePartial,
    isAssistMode,
    assistFallbackLabel,
    autoLiveModeBadge,
    preferredMode,
    refreshAutoLive,
    refreshAutomationState,
    setAutoLiveEnabled,
    setAutoLiveMode,
    recheckAutoLive,
    clearAutoLiveCooldown,
    syncYouTubeMetadataNow,
    syncAutoLiveSnapshot,
    goLiveFromAssistHint,
  };
}
