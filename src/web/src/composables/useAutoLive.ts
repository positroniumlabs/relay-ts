import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { Settings } from '@/src/api/types';
import { pushToast } from '@/src/composables/useToast';

const settingsSnapshot = ref<Settings | null>(null);
const autoLiveSaving = ref(false);
const autoLiveLoading = ref(false);
let inflightLoad: Promise<Settings | null> | null = null;

export function syncAutoLiveSnapshot(next: Settings): void {
  settingsSnapshot.value = next;
}

export function clearAutoLiveSnapshot(): void {
  settingsSnapshot.value = null;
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

export function useAutoLive() {
  const preferredMode = computed<'off' | 'idle_only' | 'takeover'>(() => {
    const s = settingsSnapshot.value;
    if (!s) return 'off';
    if (s.online.preferred_auto_mode && s.online.preferred_auto_mode !== 'off') {
      return s.online.preferred_auto_mode;
    }
    return s.online.auto_switch_preferred ? 'takeover' : 'off';
  });

  const autoLiveActive = computed<boolean>(() => {
    const s = settingsSnapshot.value;
    if (!s) return false;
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
    return preferredMode.value === 'takeover' ? 'TAKEOVER' : 'IDLE';
  });

  const autoLiveReady = computed(() => settingsSnapshot.value !== null);

  async function setAutoLiveEnabled(enable: boolean): Promise<boolean> {
    if (autoLiveSaving.value) return false;
    const current = settingsSnapshot.value ?? (await refreshAutoLive());
    if (!current) return false;
    autoLiveSaving.value = true;
    try {
      const nextPreferredMode: 'off' | 'idle_only' | 'takeover' = enable
        ? preferredMode.value === 'takeover'
          ? 'takeover'
          : 'idle_only'
        : 'off';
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
        },
        youtube: {
          ...(current.youtube ?? { rtmp_url: '' }),
          auto_transition: enable ? true : (current.youtube?.auto_transition ?? true),
          auto_mode: current.youtube?.auto_mode === 'all' ? 'all' : 'relay_only',
          auto_start: enable ? true : (current.youtube?.auto_start ?? true),
          auto_stop: enable ? true : (current.youtube?.auto_stop ?? true),
          auto_create_broadcast: enable,
          auto_thumbnail: current.youtube?.auto_thumbnail ?? true,
        },
      });
      settingsSnapshot.value = saved;
      pushToast(
        enable
          ? 'AUTOLIVE eingeschaltet: Bevorzugte Streamer starten im Idle + YT-Live & Slate werden automatisch erstellt.'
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

  return {
    settingsSnapshot,
    autoLiveReady,
    autoLiveSaving,
    autoLiveLoading,
    autoLiveActive,
    autoLivePartial,
    autoLiveModeBadge,
    preferredMode,
    refreshAutoLive,
    setAutoLiveEnabled,
    syncAutoLiveSnapshot,
  };
}
