<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ViewSubTabs, { type ViewSubTabItem } from '@/src/components/ViewSubTabs.vue';
import SettingsStartupCard from '@/src/components/settings/SettingsStartupCard.vue';
import SettingsPauseCard from '@/src/components/settings/SettingsPauseCard.vue';
import SettingsAudioCard from '@/src/components/settings/SettingsAudioCard.vue';
import { usePauseAssets } from '@/src/composables/usePauseAssets';
import { useSettingsForm } from '@/src/composables/useSettingsForm';
import { useUnsavedChanges } from '@/src/composables/useUnsavedChanges';

type ScreensAudioTab = 'screens' | 'audio';

const OWNED_SECTIONS = ['startup', 'pause', 'audio'] as const;

const route = useRoute();
const router = useRouter();

const {
  form,
  loading,
  saving,
  savingSection,
  loadError,
  sectionDirty,
  dirty,
  busySaving,
  loadSettings,
  saveSection,
  saveAll,
} = useSettingsForm(OWNED_SECTIONS);

const {
  pauseUploading,
  pauseSituationTab,
  pauseAsset,
  pausePreviewSource,
  pausePreviewIsVideo,
  startupAsset,
  startupPreviewSource,
  startupPreviewIsVideo,
  pauseAssetMetadata,
  startupAssetMetadata,
  pauseComposedUrl,
  startupComposedUrl,
  composedPreviewError,
  uploadPauseAsset,
  removePauseAsset,
} = usePauseAssets(form);

useUnsavedChanges(dirty, {
  message: 'Du hast ungespeicherte Screen-/Audio-Änderungen. Möchtest du sie verwerfen?',
});

const activeTab = computed<ScreensAudioTab>({
  get: () => (route.query.view === 'audio' ? 'audio' : 'screens'),
  set: (next) => {
    void router.replace({
      path: '/screens',
      query: next === 'screens' ? {} : { view: next },
    });
  },
});

const tabs = computed<ViewSubTabItem[]>(() => [
  {
    id: 'screens',
    label: 'Start- & Pausenscreens',
    dirty: sectionDirty('startup') || sectionDirty('pause'),
  },
  {
    id: 'audio',
    label: 'Audio & Mixer-Pipeline',
    dirty: sectionDirty('audio'),
  },
]);

onMounted(() => {
  void loadSettings(false, true);
});
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Screens &amp; Audio</h1>
      </div>
      <div class="page-actions">
        <span v-if="dirty" class="badge tone-warning">Ungespeicherte Änderungen</span>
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
      v-model="activeTab"
      :tabs="tabs"
      aria-label="Screens und Audio"
    />

    <div v-if="loadError" class="alert alert-error" role="alert">
      <span>{{ loadError }}</span>
      <button type="button" class="btn btn-ghost btn-sm" @click="loadSettings()">Erneut versuchen</button>
    </div>

    <div v-if="loading && !form" class="card empty">
      <span class="spinner spinner-lg" aria-hidden="true"></span>
      <p>Einstellungen werden geladen…</p>
    </div>

    <template v-else-if="form">
      <div v-if="activeTab === 'screens'" class="stack">
        <SettingsStartupCard
          :startup="form.startup"
          :dirty="sectionDirty('startup')"
          :saving="savingSection === 'startup'"
          :busy-saving="busySaving"
          :pause-uploading="pauseUploading"
          :startup-asset="startupAsset"
          :startup-preview-source="startupPreviewSource"
          :startup-preview-is-video="startupPreviewIsVideo"
          :startup-asset-metadata="startupAssetMetadata"
          :startup-composed-url="startupComposedUrl"
          @save="saveSection('startup')"
          @upload-asset="(kind, event) => uploadPauseAsset(kind, event, 'startup')"
          @remove-asset="(kind) => removePauseAsset(kind, 'startup')"
        />

        <SettingsPauseCard
          :pause="form.pause"
          :situation="pauseSituationTab"
          :dirty="sectionDirty('pause')"
          :saving="savingSection === 'pause'"
          :busy-saving="busySaving"
          :pause-uploading="pauseUploading"
          :pause-asset="pauseAsset"
          :pause-preview-source="pausePreviewSource"
          :pause-preview-is-video="pausePreviewIsVideo"
          :pause-asset-metadata="pauseAssetMetadata"
          :pause-composed-url="pauseComposedUrl"
          :composed-preview-error="composedPreviewError"
          @update:situation="pauseSituationTab = $event"
          @save="saveSection('pause')"
          @upload-asset="(kind, event, situation) => uploadPauseAsset(kind, event, 'pause', situation)"
          @remove-asset="(kind, situation) => removePauseAsset(kind, 'pause', situation)"
        />
      </div>

      <div v-else class="stack">
        <div v-if="sectionDirty('audio')" class="alert alert-warn">
          <strong>Sink-Neustart erforderlich:</strong> Audio-Filter und pipe:5-Änderungen werden beim nächsten Sink-Neustart wirksam.
        </div>

        <SettingsAudioCard
          v-if="form.audio"
          :audio="form.audio"
          :soundboard="form.soundboard"
          :dirty="sectionDirty('audio')"
          :saving="savingSection === 'audio'"
          :busy-saving="busySaving"
          @save="saveSection('audio')"
        />
      </div>
    </template>
  </div>
</template>
