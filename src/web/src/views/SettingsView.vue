<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, errorMessage } from '@/src/api/client';
import type {
  AuthSessionInfo,
  VideoEncoderSetting,
  VideoPreset,
  VideoTuneSetting,
  WebhookEventType,
} from '@/src/api/types';
import TotpSection from '@/src/components/TotpSection.vue';
import ViewSubTabs, { type ViewSubTabItem } from '@/src/components/ViewSubTabs.vue';
import SettingsApiKeysCard from '@/src/components/settings/SettingsApiKeysCard.vue';
import SettingsAppearanceCard from '@/src/components/settings/SettingsAppearanceCard.vue';
import SettingsBlizzardCard from '@/src/components/settings/SettingsBlizzardCard.vue';
import SettingsChatCard from '@/src/components/settings/SettingsChatCard.vue';
import SettingsDelayCard from '@/src/components/settings/SettingsDelayCard.vue';
import SettingsEarningsCard from '@/src/components/settings/SettingsEarningsCard.vue';
import SettingsMcpCard from '@/src/components/settings/SettingsMcpCard.vue';
import SettingsMonitorCard from '@/src/components/settings/SettingsMonitorCard.vue';
import SettingsRefreshCard from '@/src/components/settings/SettingsRefreshCard.vue';
import SettingsSessionsCard from '@/src/components/settings/SettingsSessionsCard.vue';
import SettingsTikTokAccountsCard from '@/src/components/settings/SettingsTikTokAccountsCard.vue';
import SettingsVideoCard from '@/src/components/settings/SettingsVideoCard.vue';
import SettingsWatchdogCard from '@/src/components/settings/SettingsWatchdogCard.vue';
import SettingsWebhooksCard from '@/src/components/settings/SettingsWebhooksCard.vue';
import { confirmAction } from '@/src/composables/useConfirm';
import { useSettingsForm } from '@/src/composables/useSettingsForm';
import { useToast } from '@/src/composables/useToast';
import { useUnsavedChanges } from '@/src/composables/useUnsavedChanges';
import {
  SETTINGS_VIEW_EDITABLE_SECTIONS,
  type SettingsGroupTabId,
} from '@/src/utils/settings-sections';

const { pushToast } = useToast();
const route = useRoute();
const router = useRouter();

const RESOLUTIONS = ['720x1280', '1280x720', '1080x1920', '1920x1080', '1600x900'];

const PRESETS: { value: VideoPreset; label: string }[] = [
  { value: 'ultrafast', label: 'Ultrafast' },
  { value: 'veryfast', label: 'Very Fast' },
  { value: 'faster', label: 'Faster' },
  { value: 'fast', label: 'Fast' },
  { value: 'medium', label: 'Medium' },
];

const TUNES: { value: VideoTuneSetting; label: string }[] = [
  { value: 'zerolatency', label: 'Zero-Latency (Standard)' },
  { value: 'film', label: 'Film (für reale Videos)' },
  { value: 'animation', label: 'Animation (für Anime/Cartoons)' },
  { value: 'off', label: 'Aus (B-Frames & Lookahead aktiv)' },
];

const ENCODERS: { value: VideoEncoderSetting; label: string }[] = [
  { value: 'auto', label: 'Auto (empfohlen)' },
  { value: 'libx264', label: 'libx264 (CPU)' },
  { value: 'h264_qsv', label: 'Intel Quick Sync (iGPU)' },
  { value: 'h264_nvenc', label: 'NVIDIA NVENC' },
  { value: 'h264_amf', label: 'AMD AMF' },
];

const WEBHOOK_EVENT_OPTIONS: { value: WebhookEventType; label: string }[] = [
  { value: 'stream_error', label: 'Stream-/Sink-Fehler' },
  { value: 'pause_limit', label: 'Pausen-Limit erreicht' },
  { value: 'reconnect_failed', label: 'Reconnect fehlgeschlagen' },
  { value: 'youtube_auth_required', label: 'YouTube-Auth abgelaufen' },
  { value: 'disk_warning', label: 'Speicher-Warnung' },
  { value: 'audio_silence', label: 'Audio-Stille' },
];

const {
  form,
  loading,
  saving,
  savingSection,
  loadError,
  apiKey,
  chatApiKey,
  earningsApiKey,
  blizzardClientSecret,
  webhookUrl,
  webhookSecret,
  sectionDirty,
  dirty,
  busySaving,
  loadSettings,
  saveSection,
  saveAll,
} = useSettingsForm(SETTINGS_VIEW_EDITABLE_SECTIONS);

const checkingOnline = ref(false);
const testingWebhook = ref(false);
const sessions = ref<AuthSessionInfo[]>([]);
const sessionsError = ref('');
const sessionsLoading = ref(false);

const restartRequired = computed(() => sectionDirty('delay') || sectionDirty('video'));

useUnsavedChanges(dirty, {
  message: 'Du hast ungespeicherte Einstellungen. Möchtest du sie verwerfen und die Seite verlassen?',
});

const activeTab = computed<SettingsGroupTabId>({
  get: () => {
    const raw = route.query.view;
    if (raw === 'integrations' || raw === 'security' || raw === 'appearance') return raw;
    return 'pipeline';
  },
  set: (next) => {
    void router.replace({
      path: '/settings',
      query: next === 'pipeline' ? {} : { view: next },
    });
  },
});

const tabs = computed<ViewSubTabItem[]>(() => [
  {
    id: 'pipeline',
    label: 'Stream & Pipeline',
    dirty:
      sectionDirty('delay') ||
      sectionDirty('video') ||
      sectionDirty('watchdog') ||
      sectionDirty('refresh'),
  },
  {
    id: 'integrations',
    label: 'Feeds & Integrationen',
    dirty:
      sectionDirty('monitor') ||
      sectionDirty('earnings') ||
      sectionDirty('blizzard') ||
      sectionDirty('chat') ||
      sectionDirty('webhooks') ||
      sectionDirty('mcp'),
  },
  { id: 'security', label: 'Sicherheit & Konten' },
  { id: 'appearance', label: 'Darstellung' },
]);

function toggleWebhookEvent(event: WebhookEventType): void {
  const hooks = form.value?.webhooks;
  if (!hooks) return;
  const idx = hooks.events.indexOf(event);
  if (idx >= 0) hooks.events.splice(idx, 1);
  else hooks.events.push(event);
}

async function sendTestWebhook(): Promise<void> {
  testingWebhook.value = true;
  try {
    const result = await api.webhooks.test();
    pushToast(`Test-Webhook gesendet (HTTP ${result.status}).`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    testingWebhook.value = false;
  }
}

async function checkOnline(): Promise<void> {
  checkingOnline.value = true;
  try {
    await api.system.checkOnline();
    pushToast('Online-Status aktualisiert.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    checkingOnline.value = false;
  }
}

async function loadSessions(): Promise<void> {
  sessionsLoading.value = true;
  try {
    const response = await api.auth.sessions();
    sessions.value = response.sessions;
    sessionsError.value = '';
  } catch (error) {
    sessionsError.value = errorMessage(error);
  } finally {
    sessionsLoading.value = false;
  }
}

async function revokeSession(session: AuthSessionInfo): Promise<void> {
  if (
    !(await confirmAction(`Sitzung von ${session.user} abmelden?`, {
      title: 'Sitzung abmelden',
      confirmLabel: 'Abmelden',
    }))
  ) {
    return;
  }
  try {
    await api.auth.revokeSession(session.id);
    await loadSessions();
    pushToast('Sitzung abgemeldet.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

async function revokeAllSessions(): Promise<void> {
  if (
    !(await confirmAction('Alle Sessions abmelden? Du musst dich danach neu anmelden.', {
      title: 'Alle Sessions abmelden',
      confirmLabel: 'Alle abmelden',
    }))
  ) {
    return;
  }
  try {
    await api.auth.revokeAllSessions();
    window.location.assign('/login');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

onMounted(() => {
  void loadSettings(false, true);
  void loadSessions();
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Einstellungen</h1>
      </div>
      <div class="page-actions">
        <span v-if="dirty" class="badge tone-warning">Ungespeicherte Änderungen</span>
        <RouterLink to="/screens" class="btn btn-ghost">Screens &amp; Audio</RouterLink>
        <button
          type="button"
          class="btn btn-ghost"
          :disabled="loading || busySaving"
          @click="loadSettings()"
        >
          Zurücksetzen
        </button>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!form || !dirty || busySaving"
          @click="saveAll"
        >
          <span v-if="saving" class="spinner" aria-hidden="true"></span>
          Alles speichern
        </button>
      </div>
    </div>

    <ViewSubTabs
      v-if="form"
      v-model="activeTab"
      :tabs="tabs"
      aria-label="Einstellungen: Bereiche"
    />

    <div v-if="loadError" class="alert alert-error" role="alert">
      <span>{{ loadError }}</span>
      <button type="button" class="btn btn-ghost btn-sm" @click="loadSettings()">Erneut versuchen</button>
    </div>

    <div v-if="loading && !form" class="card empty">
      <span class="spinner spinner-lg" aria-hidden="true"></span>
      <p>Einstellungen werden geladen…</p>
    </div>

    <form v-else-if="form" class="stack" @submit.prevent="saveAll">
      <div v-if="restartRequired" class="alert alert-warn">
        <strong>Neustart erforderlich:</strong> Änderungen an Video- oder Verzögerungseinstellungen werden erst
        nach einem Neustart des Streams wirksam.
      </div>

      <template v-if="activeTab === 'pipeline'">
        <SettingsDelayCard
          :model="form.delay_buffer"
          :video="form.video"
          :dirty="sectionDirty('delay')"
          :saving="savingSection === 'delay'"
          :busy-saving="busySaving"
          @save="saveSection('delay')"
        />

        <SettingsVideoCard
          :video="form.video"
          :source="form.source"
          :resolutions="RESOLUTIONS"
          :presets="PRESETS"
          :tunes="TUNES"
          :encoders="ENCODERS"
          :dirty="sectionDirty('video')"
          :saving="savingSection === 'video'"
          :busy-saving="busySaving"
          @save="saveSection('video')"
        />

        <SettingsWatchdogCard
          :watchdog="form.watchdog"
          :sink="form.sink ?? { rw_timeout_seconds: 15 }"
          :dirty="sectionDirty('watchdog')"
          :saving="savingSection === 'watchdog'"
          :busy-saving="busySaving"
          @save="saveSection('watchdog')"
        />

        <SettingsRefreshCard
          :refresh="form.auto_refresh"
          :dirty="sectionDirty('refresh')"
          :saving="savingSection === 'refresh'"
          :busy-saving="busySaving"
          @save="saveSection('refresh')"
        />
      </template>

      <template v-else-if="activeTab === 'integrations'">
        <SettingsMonitorCard
          :online="form.online"
          :api-key="apiKey"
          :checking-online="checkingOnline"
          :dirty="sectionDirty('monitor')"
          :saving="savingSection === 'monitor'"
          :busy-saving="busySaving"
          @update:api-key="apiKey = $event"
          @check-online="checkOnline"
          @save="saveSection('monitor')"
        />

        <SettingsEarningsCard
          :earnings="form.earnings"
          :earnings-api-key="earningsApiKey"
          :dirty="sectionDirty('earnings')"
          :saving="savingSection === 'earnings'"
          :busy-saving="busySaving"
          @update:earnings-api-key="earningsApiKey = $event"
          @save="saveSection('earnings')"
        />

        <SettingsBlizzardCard
          v-if="form.blizzard"
          :blizzard="form.blizzard"
          :blizzard-client-secret="blizzardClientSecret"
          :dirty="sectionDirty('blizzard')"
          :saving="savingSection === 'blizzard'"
          :busy-saving="busySaving"
          @update:blizzard-client-secret="blizzardClientSecret = $event"
          @save="saveSection('blizzard')"
        />

        <SettingsChatCard
          :chat="form.chat"
          :chat-api-key="chatApiKey"
          :dirty="sectionDirty('chat')"
          :saving="savingSection === 'chat'"
          :busy-saving="busySaving"
          @update:chat-api-key="chatApiKey = $event"
          @save="saveSection('chat')"
        />

        <SettingsWebhooksCard
          v-if="form.webhooks"
          :webhooks="form.webhooks"
          :webhook-url="webhookUrl"
          :webhook-secret="webhookSecret"
          :testing-webhook="testingWebhook"
          :event-options="WEBHOOK_EVENT_OPTIONS"
          :dirty="sectionDirty('webhooks')"
          :saving="savingSection === 'webhooks'"
          :busy-saving="busySaving"
          @update:webhook-url="webhookUrl = $event"
          @update:webhook-secret="webhookSecret = $event"
          @test="sendTestWebhook"
          @toggle-event="toggleWebhookEvent"
          @save="saveSection('webhooks')"
        />

        <SettingsMcpCard
          v-if="form.mcp"
          :mcp="form.mcp"
          :dirty="sectionDirty('mcp')"
          :saving="savingSection === 'mcp'"
          :busy-saving="busySaving"
          @save="saveSection('mcp')"
        />
      </template>

      <template v-else-if="activeTab === 'security'">
        <SettingsTikTokAccountsCard />

        <SettingsApiKeysCard />

        <TotpSection />

        <SettingsSessionsCard
          :sessions="sessions"
          :sessions-loading="sessionsLoading"
          :sessions-error="sessionsError"
          @revoke="revokeSession"
          @revoke-all="revokeAllSessions"
        />
      </template>

      <template v-else>
        <SettingsAppearanceCard />
      </template>

      <div v-if="activeTab === 'pipeline' || activeTab === 'integrations'" class="form-actions">
        <span v-if="dirty" class="muted small">Ungespeicherte Änderungen</span>
        <button
          type="button"
          class="btn btn-ghost"
          :disabled="!dirty || busySaving"
          @click="loadSettings()"
        >
          Verwerfen
        </button>
        <button type="submit" class="btn btn-primary" :disabled="!dirty || busySaving">
          <span v-if="saving" class="spinner" aria-hidden="true"></span>
          Alles speichern
        </button>
      </div>
    </form>
  </div>
</template>
