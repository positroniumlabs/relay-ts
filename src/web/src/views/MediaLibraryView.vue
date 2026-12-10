<script setup lang="ts">
import { computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ViewSubTabs, { type ViewSubTabItem } from '@/src/components/ViewSubTabs.vue';
import MediaView from '@/src/views/MediaView.vue';
import PlaylistsView from '@/src/views/PlaylistsView.vue';
import SoundboardView from '@/src/views/SoundboardView.vue';
import { useStore } from '@/src/composables/useStore';

type MediaLibraryTab = 'videos' | 'playlists' | 'soundboard';

const route = useRoute();
const router = useRouter();
const { store } = useStore();

function resolveTab(raw: unknown): MediaLibraryTab {
  if (raw === 'playlists' || raw === 'soundboard') return raw;
  return 'videos';
}

const activeTab = computed<MediaLibraryTab>({
  get: () => resolveTab(route.query.view ?? route.query.tab),
  set: (next) => {
    void router.replace({
      path: '/media',
      query: next === 'videos' ? {} : { view: next },
    });
  },
});

watch(
  () => route.query.tab,
  (legacyTab) => {
    if (legacyTab === 'playlists' || legacyTab === 'soundboard') {
      void router.replace({ path: '/media', query: { view: legacyTab } });
    }
  },
  { immediate: true },
);

const tabs = computed<ViewSubTabItem[]>(() => [
  { id: 'videos', label: 'Videos' },
  { id: 'playlists', label: 'Playlists', badge: store.playlists.length },
  { id: 'soundboard', label: 'Soundboard', badge: store.soundboard?.sounds.length ?? 0 },
]);
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Mediathek</h1>
      </div>
    </div>

    <ViewSubTabs
      v-model="activeTab"
      :tabs="tabs"
      aria-label="Mediathek-Bereiche"
    />

    <MediaView v-if="activeTab === 'videos'" embedded />
    <PlaylistsView v-else-if="activeTab === 'playlists'" embedded />
    <SoundboardView v-else />
  </div>
</template>
