import { DEFAULT_DELAY_MIB } from '../../../shared/compositor-budget.js';
import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { Settings, SettingsUpdate } from '@/src/api/types';
import { syncAutoLiveSnapshot } from '@/src/composables/useAutoLive';
import { useToast } from '@/src/composables/useToast';
import {
  SETTINGS_SECTIONS,
  applySavedSection,
  buildSectionPayload,
  isSectionDirty,
  type EditableSettingsSectionId,
  type SettingsSecretsDraft,
} from '@/src/utils/settings-sections';

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function normalizeSettingsDefaults(settings: Settings): Settings {
  settings.source.uri_cache_minutes ??= 3;
  settings.source.cookie_mode ??= 'fallback';
  settings.delay_buffer.compositor_max_mib ??= DEFAULT_DELAY_MIB;
  settings.delay_buffer.catchup_rate ??= 1.01;
  settings.sink ??= { rw_timeout_seconds: 15 };
  settings.audio ??= {
    normalize: 'off',
    target_lufs: -16,
    gain_db: 0,
    silence_detect: false,
    silence_threshold_db: -50,
    silence_seconds: 15,
  };
  settings.soundboard ??= {
    enabled: false,
    ducking: true,
    duck_db: -12,
    master_gain_db: 0,
    sfx_gain_db: 0,
    music_gain_db: 0,
    max_concurrent: 4,
    cache_mb: 128,
  };
  settings.webhooks ??= {
    enabled: false,
    url_set: false,
    url_host: '',
    format: 'generic',
    secret_set: false,
    cooldown_seconds: 60,
    events: [
      'stream_error',
      'pause_limit',
      'reconnect_failed',
      'youtube_auth_required',
      'disk_warning',
    ],
  };
  settings.pause.disconnect_max_minutes ??= 0;
  settings.pause.disconnect_asset ??= '';
  settings.pause.situations ??= {
    disconnect: {
      text: 'Verbindung unterbrochen',
      subtext: 'Stream wird gleich fortgesetzt…',
      background: settings.pause.disconnect_asset || '',
      text_color: '',
      color: '',
    },
    offline: {
      text: 'Streamer ist offline',
      subtext: 'Gleich geht es weiter.',
      background: '',
      text_color: '',
      color: '',
    },
    manual: {
      text: settings.pause.text || 'Stream pausiert',
      subtext: settings.pause.subtext || 'Wir sind gleich zurück.',
      background: settings.pause.background || '',
      text_color: '',
      color: '',
    },
  };
  settings.streaming.global_key_enabled ??= false;
  settings.streaming.global_youtube_key_set ??= false;
  settings.youtube ??= { rtmp_url: '' };
  settings.earnings.gift_source_url ??= '';
  settings.earnings.gift_poll_interval ??= 4;
  settings.blizzard ??= {
    enabled: false,
    client_id: '',
    client_secret_set: false,
    region: 'eu',
    namespace: '',
    character_name: '',
    character_surname: '',
    interval: 120,
  };
  return settings;
}

export function useSettingsForm(ownedSections: readonly EditableSettingsSectionId[]) {
  const { pushToast } = useToast();

  const form = ref<Settings | null>(null);
  const baseline = ref<Settings | null>(null);
  const loading = ref(true);
  const saving = ref(false);
  const savingSection = ref<EditableSettingsSectionId | null>(null);
  const loadError = ref('');

  const apiKey = ref('');
  const chatApiKey = ref('');
  const earningsApiKey = ref('');
  const blizzardClientSecret = ref('');
  const globalYoutubeKey = ref('');
  const clearGlobalYoutubeKey = ref(false);
  const webhookUrl = ref('');
  const webhookSecret = ref('');

  const secretsDraft = computed<SettingsSecretsDraft>(() => ({
    onlineApiKey: apiKey.value,
    chatApiKey: chatApiKey.value,
    earningsApiKey: earningsApiKey.value,
    blizzardClientSecret: blizzardClientSecret.value,
    globalYoutubeKey: globalYoutubeKey.value,
    clearGlobalYoutubeKey: clearGlobalYoutubeKey.value,
    webhookUrl: webhookUrl.value,
    webhookSecret: webhookSecret.value,
  }));

  function sectionDirty(section: EditableSettingsSectionId): boolean {
    if (!form.value || !baseline.value) return false;
    return isSectionDirty(section, form.value, baseline.value, secretsDraft.value);
  }

  const dirty = computed(() => ownedSections.some((section) => sectionDirty(section)));
  const busySaving = computed(() => saving.value || savingSection.value !== null);

  function sectionLabel(section: EditableSettingsSectionId): string {
    return SETTINGS_SECTIONS.find((entry) => entry.id === section)?.label ?? section;
  }

  function clearSecrets(section?: EditableSettingsSectionId): void {
    if (!section || section === 'monitor') apiKey.value = '';
    if (!section || section === 'chat') chatApiKey.value = '';
    if (!section || section === 'earnings') earningsApiKey.value = '';
    if (!section || section === 'blizzard') blizzardClientSecret.value = '';
    if (!section || section === 'title') {
      globalYoutubeKey.value = '';
      clearGlobalYoutubeKey.value = false;
    }
    if (!section || section === 'webhooks') {
      webhookUrl.value = '';
      webhookSecret.value = '';
    }
  }

  async function loadSettings(silent = false, keepEdits = false): Promise<void> {
    if (!silent) loading.value = true;
    loadError.value = '';
    try {
      const settings = normalizeSettingsDefaults(await api.settings.get());
      if (keepEdits && dirty.value && form.value) {
        baseline.value = clone(settings);
        return;
      }
      form.value = clone(settings);
      baseline.value = clone(settings);
      syncAutoLiveSnapshot(settings);
      clearSecrets();
    } catch (error) {
      loadError.value = errorMessage(error);
    } finally {
      loading.value = false;
    }
  }

  async function saveSection(section: EditableSettingsSectionId): Promise<void> {
    const current = form.value;
    if (!current || !baseline.value || busySaving.value) return;
    const payload = buildSectionPayload(section, current, secretsDraft.value);
    savingSection.value = section;
    try {
      const saved = normalizeSettingsDefaults(await api.settings.update(payload));
      syncAutoLiveSnapshot(saved);
      if (form.value && baseline.value) {
        applySavedSection(section, form.value, saved);
        applySavedSection(section, baseline.value, saved);
      }
      clearSecrets(section);
      pushToast(`Bereich „${sectionLabel(section)}“ gespeichert.`, 'success');
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    } finally {
      savingSection.value = null;
    }
  }

  async function saveAll(): Promise<void> {
    const current = form.value;
    if (!current || busySaving.value) return;
    const combined: Partial<SettingsUpdate> = {};
    for (const section of ownedSections) {
      Object.assign(combined, buildSectionPayload(section, current, secretsDraft.value));
    }
    saving.value = true;
    try {
      const saved = normalizeSettingsDefaults(
        await api.settings.update(combined as SettingsUpdate),
      );
      syncAutoLiveSnapshot(saved);
      if (form.value && baseline.value) {
        for (const section of ownedSections) {
          applySavedSection(section, form.value, saved);
          applySavedSection(section, baseline.value, saved);
        }
      }
      clearSecrets();
      pushToast('Einstellungen gespeichert.', 'success');
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    } finally {
      saving.value = false;
    }
  }

  return {
    form,
    baseline,
    loading,
    saving,
    savingSection,
    loadError,
    apiKey,
    chatApiKey,
    earningsApiKey,
    blizzardClientSecret,
    globalYoutubeKey,
    clearGlobalYoutubeKey,
    webhookUrl,
    webhookSecret,
    secretsDraft,
    sectionDirty,
    dirty,
    busySaving,
    loadSettings,
    saveSection,
    saveAll,
  };
}
