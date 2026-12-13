import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  PreferredAutoMode,
  Settings,
  YouTubeAutomationHistoryEntry,
  YouTubeAutomationRuntimeState,
} from '@/src/api/types';
import { pushToast } from '@/src/composables/useToast';

const settingsSnapshot = ref<Settings | null>(null);
const automationState = ref<YouTubeAutomationRuntimeState | null>(null);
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

export function useAutoLive() {
  const preferredMode = computed<PreferredAutoMode>(() => {
    const s = settingsSnapshot.value;
    if (!s) return 'off';
    if (s.online.preferred_auto_mode && s.online.preferred_auto_mode !== 'off') {
      return s.online.preferred_auto_mode;
    }
    return s.online.auto_switch_preferred ? 'takeover' : 'off';
  });

  const isAssistMode = computed<boolean>(() => {
    const s = settingsSnapshot.value;
    if (!s) return false;
    return Boolean(
      s.online.enabled &&
        preferredMode.value === 'assist' &&
        s.youtube?.auto_transition !== false,
    );
  });

  const assistFallbackLabel = computed<string | null>(() => {
    const s = settingsSnapshot.value;
    if (!s || preferredMode.value !== 'assist') return null;
    const fb = s.online.assist_fallback_mode ?? 'off';
    if (fb === 'off') return null;
    const mins = s.online.assist_fallback_offline_minutes ?? 0;
    const modeName = fb === 'takeover' ? 'TAKEOVER' : 'IDLE';
    return mins > 0 ? `Fallback ${modeName} (${mins}m Offline)` : `Fallback ${modeName}`;
  });

  const autoLiveActive = computed<boolean>(() => {
    const s = settingsSnapshot.value;
    if (!s) return false;
    if (preferredMode.value === 'assist') {
      return Boolean(s.online.enabled && s.youtube?.auto_transition !== false);
    }
    return Boolean(
      s.online.enabled &&
        preferredMode.value !== 'off' &&
        s.youtube?.auto_transition !== false &&
        s.youtube?.auto_create_broadcast,
    );
  });

  const autoLivePartial = computed<boolean>(() => {
    const s = settingsSnapshot.value;
    if (!s || autoLiveActive.value) return false;
    return Boolean(s.online.enabled && (preferredMode.value !== 'off' || s.youtube?.auto_create_broadcast));
  });

  const autoLiveModeBadge = computed<string>(() => {
    if (!settingsSnapshot.value) return '…';
    if (!autoLiveActive.value) return autoLivePartial.value ? 'TEILWEISE' : 'AUS';
    if (preferredMode.value === 'assist') return 'ASSIST';
    return preferredMode.value === 'takeover' ? 'TAKEOVER' : 'IDLE';
  });

  const autoLiveReady = computed(() => settingsSnapshot.value !== null);

  async function setAutoLiveMode(nextPreferredMode: PreferredAutoMode): Promise<boolean> {
    if (autoLiveSaving.value) return false;
    const current = settingsSnapshot.value ?? (await refreshAutoLive());
    if (!current) return false;
    autoLiveSaving.value = true;
    const enable = nextPreferredMode !== 'off';
    try {
      const saved = await api.settings.update({
        online: {
          enabled: enable ? true : current.online.enabled,
          provider: current.online.provider,
          account_id: current.online.account_id,
          source_url: current.online.source_url,
          interval: current.online.interval,
          preferred_auto_mode: nextPreferredMode,
          auto_switch_preferred: nextPreferredMode === 'takeover',
          preempt_higher_priority: current.online.preempt_higher_priority ?? true,
          assist_fallback_mode: current.online.assist_fallback_mode ?? 'off',
          assist_fallback_offline_minutes: current.online.assist_fallback_offline_minutes ?? 0,
          idle_allow_while_screen: current.online.idle_allow_while_screen ?? false,
          offline_fallback_target: current.online.offline_fallback_target ?? '',
        },
        youtube: {
          ...(current.youtube ?? { rtmp_url: '' }),
          auto_transition: enable ? true : (current.youtube?.auto_transition ?? true),
          auto_mode: current.youtube?.auto_mode === 'all' ? 'all' : 'relay_only',
          auto_start: enable
            ? current.youtube?.auto_start === false || current.youtube?.auto_start === 'off'
              ? true
              : (current.youtube?.auto_start ?? true)
            : (current.youtube?.auto_start ?? true),
          auto_stop: enable
            ? current.youtube?.auto_stop === false || current.youtube?.auto_stop === 'off'
              ? true
              : (current.youtube?.auto_stop ?? true)
            : (current.youtube?.auto_stop ?? true),
          auto_create_broadcast:
            nextPreferredMode === 'assist'
              ? Boolean(current.youtube?.auto_create_broadcast)
              : enable,
          auto_thumbnail: current.youtube?.auto_thumbnail ?? true,
        },
      });
      settingsSnapshot.value = saved;
      void refreshAutomationState(true);
      pushToast(
        nextPreferredMode === 'assist'
          ? 'AUTOLIVE (Assist-Modus) eingeschaltet: Begleitet aktive Eigen-Streams ohne Auto-Start/Stop.'
          : nextPreferredMode === 'idle_only'
            ? 'AUTOLIVE (IDLE) eingeschaltet.'
            : nextPreferredMode === 'takeover'
              ? 'AUTOLIVE (TAKEOVER) eingeschaltet.'
              : 'AUTOLIVE ausgeschaltet.',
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
      ? preferredMode.value === 'takeover' || preferredMode.value === 'assist'
        ? preferredMode.value
        : 'idle_only'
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
