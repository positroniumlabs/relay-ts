<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import AppHeader from '@/src/components/AppHeader.vue';
import AppBottomNav from '@/src/components/AppBottomNav.vue';
import SectionTabs from '@/src/components/SectionTabs.vue';
import WorkbenchBottomDock from '@/src/components/cockpit/WorkbenchBottomDock.vue';
import ToastHost from '@/src/components/ToastHost.vue';
import PwaPrompt from '@/src/components/PwaPrompt.vue';
import ConfirmDialog from '@/src/components/ConfirmDialog.vue';
import UnsavedChangesDialog from '@/src/components/UnsavedChangesDialog.vue';
import CommandPalette from '@/src/components/CommandPalette.vue';
import DiscoveryPanel from '@/src/components/discovery/DiscoveryPanel.vue';
import { desktopNavSide } from '@/src/navigation';
import { checkServerVersion } from '@/src/composables/usePwa';
import { bootstrap, stopEvents, useStore } from '@/src/composables/useStore';
import { useTelegramWebApp } from '@/src/composables/useTelegramWebApp';
import { prefetchPrimaryRoutes } from '@/src/router/prefetch';

const route = useRoute();
const router = useRouter();
const { store } = useStore();
const { initTelegramWebApp, syncBackButton } = useTelegramWebApp();
const mainContent = ref<HTMLElement | null>(null);

const isAuthLayout = computed(() => route.meta.layout === 'auth');
const isDeckLayout = computed(() => route.meta.layout === 'deck');
const isCockpitWorkbench = computed(() => route.path === '/');

function focusMain(event: MouseEvent): void {
  event.preventDefault();
  mainContent.value?.focus();
}

onMounted(() => {
  initTelegramWebApp();
  if (store.authenticated) void bootstrap();
  // Warm the primary view chunks once the shell has painted (#88).
  prefetchPrimaryRoutes();
});

watch(
  () => route.fullPath,
  () => {
    const showBack = route.path !== '/' && route.meta.layout !== 'auth';
    syncBackButton(showBack, () => {
      if (window.history.length > 1) {
        router.back();
      } else {
        void router.push('/');
      }
    });
  },
  { immediate: true },
);

watch(
  () => store.authenticated,
  (authenticated) => {
    if (authenticated) void bootstrap();
  },
);

// A newer server version means this bundle is stale; force a fresh load.
watch(
  () => store.status?.version,
  (version) => checkServerVersion(version),
  { immediate: true },
);

onBeforeUnmount(() => {
  syncBackButton(false);
  stopEvents();
});
</script>

<template>
  <div v-if="isAuthLayout" class="auth-shell">
    <router-view />
  </div>

  <div v-else-if="isDeckLayout" class="deck-shell">
    <router-view />
  </div>

  <div v-else class="app-shell">
    <a class="skip-link" href="#main-content" @click="focusMain">Zum Inhalt springen</a>
    <div :class="['app-main', `nav-${desktopNavSide}`, { 'is-workbench': isCockpitWorkbench }]">
      <AppHeader />
      <SectionTabs />
      <main id="main-content" ref="mainContent" class="content" :class="{ 'content-flush': isCockpitWorkbench }" tabindex="-1">
        <RouterView v-slot="{ Component, route: viewRoute }">
          <Transition name="view" mode="out-in">
            <component :is="Component" :key="viewRoute.path" />
          </Transition>
        </RouterView>
      </main>
      <WorkbenchBottomDock />
    </div>
    <AppBottomNav />
  </div>

  <DiscoveryPanel />
  <ToastHost />
  <PwaPrompt />
  <ConfirmDialog />
  <UnsavedChangesDialog />
  <CommandPalette />
</template>
