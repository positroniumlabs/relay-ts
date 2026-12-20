import { ref, watch, type Ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  AssistFallbackMode,
  AutoStartTimeWindow,
  BroadcastTemplateSettings,
  OnlineSettings,
  PreferredAutoMode,
  Settings,
  YouTubeStatus,
} from '@/src/api/types';
import type { YouTubeAutomationPatch } from '@/src/components/youtube/YouTubeAutoLiveTab.vue';

export interface UseYouTubeAutoLiveSettingsOptions {
  status: Ref<YouTubeStatus | null>;
  syncAutoLiveSnapshot: (settings: Settings) => void;
  refreshAutomationState: (force?: boolean) => Promise<unknown>;
  refreshAutoLive: (force?: boolean) => Promise<unknown>;
  refreshStreamers: () => Promise<void>;
  notify: (message: string, tone: 'success' | 'error') => void;
}

export function useYouTubeAutoLiveSettings(options: UseYouTubeAutoLiveSettingsOptions) {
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
  const autoLiveDisconnectGraceSeconds = ref(45);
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

  watch(
    () => options.status.value?.automation,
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

  function hydrateFromSettings(settings: Settings | null): void {
    if (!settings) return;
    if (settings.streaming) {
      globalKeyEnabled.value = Boolean(settings.streaming.global_key_enabled);
      globalKeySet.value = Boolean(settings.streaming.global_youtube_key_set);
      globalKeyTitleTemplate.value = settings.streaming.title_template || '{name} – LIVE';
    }
    youtubeRtmpUrl.value = settings.youtube?.rtmp_url ?? '';
    if (settings.online) {
      onlineSettings.value = settings.online;
      preemptHigherPriority.value = settings.online.preempt_higher_priority ?? true;
      assistFallbackMode.value = settings.online.assist_fallback_mode ?? 'off';
      assistFallbackOfflineMinutes.value = settings.online.assist_fallback_offline_minutes ?? 0;
      idleAllowWhileScreen.value = Boolean(settings.online.idle_allow_while_screen);
      autoLiveDisconnectGraceSeconds.value = settings.online.autolive_disconnect_grace_seconds ?? 45;
      offlineFallbackTarget.value = settings.online.offline_fallback_target ?? '';
      const rawMode = settings.online.preferred_auto_mode as string | undefined;
      preferredAutoMode.value =
        rawMode === 'assist' || rawMode === 'semi' || rawMode === 'full'
          ? rawMode
          : rawMode === 'idle_only'
            ? 'semi'
            : rawMode === 'takeover'
              ? 'full'
              : settings.online.auto_switch_preferred
                ? 'semi'
                : 'off';
    }
    if (settings.youtube?.broadcast_template) {
      broadcastTemplate.value = settings.youtube.broadcast_template;
    }
    options.syncAutoLiveSnapshot(settings);
  }

  async function saveGlobalKey(saveOpts?: { clearKey?: boolean; enabled?: boolean }): Promise<void> {
    globalKeySaving.value = true;
    try {
      const nextEnabled = saveOpts?.enabled ?? globalKeyEnabled.value;
      const trimmedKey = globalKeyInput.value.trim();
      const saved = await api.settings.update({
        streaming: {
          title_template: globalKeyTitleTemplate.value,
          global_key_enabled: nextEnabled,
          ...(saveOpts?.clearKey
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
      await options.refreshStreamers().catch(() => undefined);
      options.notify(
        saveOpts?.clearKey
          ? 'Globaler YouTube-Key gelöscht.'
          : 'YouTube-Key & Ingest gespeichert.',
        'success',
      );
    } catch (err) {
      options.notify(errorMessage(err), 'error');
    } finally {
      globalKeySaving.value = false;
    }
  }

  async function saveAutomation(patch: YouTubeAutomationPatch): Promise<void> {
    const current = options.status.value?.automation;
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
      if (options.status.value) {
        options.status.value = { ...options.status.value, automation };
      }
      metadataCooldownSeconds.value = automation.metadata_update_cooldown_seconds;
      metadataDailyCreditLimit.value = automation.metadata_daily_credit_limit;
      void options.refreshAutoLive(true);
      void options.refreshAutomationState(true);
      options.notify('YouTube-Automatik gespeichert.', 'success');
    } catch (err) {
      options.notify(errorMessage(err), 'error');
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
    disconnectGraceSeconds?: number,
  ): Promise<void> {
    if (!onlineSettings.value) return;
    preferredSaving.value = true;
    const isPureModeSwitch =
      preempt === undefined &&
      fallbackMode === undefined &&
      fallbackMinutes === undefined &&
      idleAllowScreen === undefined &&
      fallbackTarget === undefined &&
      disconnectGraceSeconds === undefined;
    try {
      if (isPureModeSwitch) {
        const res = await api.youtube.setAutoLiveMode(mode);
        hydrateFromSettings(res.settings);
        void options.refreshAutomationState(true);
        const msg =
          mode === 'assist'
            ? 'Assist-Modus aktiviert (Streamer-Wechsel & YT-Metadaten ohne Auto-Start/Stop).'
            : mode === 'semi'
              ? 'Halbautomatisch aktiviert (Auto-Start bei Idle + Assist, kein Auto-Stop).'
              : mode === 'full'
                ? 'Vollautomatisch aktiviert (Auto-Start, Wechsel, YT & Auto-Stop).'
                : 'AutoLive deaktiviert (laufender Stream läuft manuell weiter).';
        options.notify(
          res.switched_monitor_provider
            ? `${msg} Online-Monitor wurde auf TokTracker mit TikTok-Fallback umgestellt.`
            : msg,
          'success',
        );
        return;
      }

      const nextPreempt = preempt ?? preemptHigherPriority.value;
      const nextFallback = fallbackMode ?? assistFallbackMode.value;
      const nextFallbackMin = Math.max(
        0,
        Math.min(1440, Math.round(fallbackMinutes ?? assistFallbackOfflineMinutes.value ?? 0)),
      );
      const nextIdleAllowScreen = idleAllowScreen ?? idleAllowWhileScreen.value;
      const nextDisconnectGrace = Math.max(
        0,
        Math.min(300, Math.round(disconnectGraceSeconds ?? autoLiveDisconnectGraceSeconds.value ?? 45)),
      );
      const nextFallbackTarget = fallbackTarget ?? offlineFallbackTarget.value;
      const nextOnline = {
        enabled: mode !== 'off' ? true : onlineSettings.value.enabled,
        provider: onlineSettings.value.provider,
        account_id: onlineSettings.value.account_id,
        source_url: onlineSettings.value.source_url,
        interval: onlineSettings.value.interval,
        auto_switch_preferred: mode === 'semi' || mode === 'full',
        preferred_auto_mode: mode,
        preempt_higher_priority: nextPreempt,
        assist_fallback_mode: nextFallback,
        assist_fallback_offline_minutes: nextFallbackMin,
        idle_allow_while_screen: nextIdleAllowScreen,
        autolive_disconnect_grace_seconds: nextDisconnectGrace,
        offline_fallback_target: nextFallbackTarget,
      };
      const saved = await api.settings.update({ online: nextOnline });
      options.syncAutoLiveSnapshot(saved);
      onlineSettings.value = saved.online;
      preferredAutoMode.value = mode;
      preemptHigherPriority.value = saved.online.preempt_higher_priority ?? nextPreempt;
      assistFallbackMode.value = saved.online.assist_fallback_mode ?? nextFallback;
      assistFallbackOfflineMinutes.value =
        saved.online.assist_fallback_offline_minutes ?? nextFallbackMin;
      idleAllowWhileScreen.value = Boolean(saved.online.idle_allow_while_screen);
      autoLiveDisconnectGraceSeconds.value =
        saved.online.autolive_disconnect_grace_seconds ?? nextDisconnectGrace;
      offlineFallbackTarget.value = saved.online.offline_fallback_target ?? nextFallbackTarget;
      void options.refreshAutomationState(true);
      options.notify(
        preempt !== undefined
          ? `Prioritäts-Wechsel ${nextPreempt ? 'aktiviert' : 'deaktiviert'}.`
          : fallbackMode !== undefined || fallbackMinutes !== undefined
            ? 'Assist-Fallback gespeichert.'
            : disconnectGraceSeconds !== undefined
              ? `Abbruch-Kulanz auf ${nextDisconnectGrace} s gespeichert.`
              : 'AutoLive-Einstellungen gespeichert.',
        'success',
      );
    } catch (err) {
      options.notify(errorMessage(err), 'error');
    } finally {
      preferredSaving.value = false;
    }
  }

  async function saveBroadcastTemplate(): Promise<void> {
    const mode = options.status.value?.automation.mode ?? 'relay_only';
    templateSaving.value = true;
    try {
      await api.youtube.updateAutomation({
        mode,
        broadcast_template: broadcastTemplate.value,
      });
      options.notify('Titel- & Beschreibungs-Baukasten gespeichert.', 'success');
    } catch (err) {
      options.notify(errorMessage(err), 'error');
    } finally {
      templateSaving.value = false;
    }
  }

  return {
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
  };
}
