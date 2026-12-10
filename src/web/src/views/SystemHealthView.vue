<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ViewSubTabs, { type ViewSubTabItem } from '@/src/components/ViewSubTabs.vue';
import LogsView from '@/src/views/LogsView.vue';
import DiagnosticsView from '@/src/views/DiagnosticsView.vue';
import { useStore } from '@/src/composables/useStore';
import { stateLabel, stateTone } from '@/src/utils/format';

type SystemHealthTab = 'logs' | 'diagnostics';

const route = useRoute();
const router = useRouter();
const { store } = useStore();

const activeTab = computed<SystemHealthTab>({
  get: () => (route.query.view === 'diagnostics' ? 'diagnostics' : 'logs'),
  set: (next) => {
    const query = { ...route.query };
    if (next === 'logs') delete query.view;
    else query.view = next;
    void router.replace({ path: '/logs', query });
  },
});

const tabs: readonly ViewSubTabItem[] = [
  { id: 'logs', label: 'Logs & Audit' },
  { id: 'diagnostics', label: 'Diagnose & Backup' },
];
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Logs &amp; Diagnose</h1>
      </div>
      <div class="page-actions">
        <span v-if="store.status" class="badge" :class="`tone-${stateTone(store.status.state)}`">
          {{ stateLabel(store.status.state) }}
        </span>
        <span class="conn" :class="`conn-${store.connectionMode}`">
          <span class="conn-dot" aria-hidden="true"></span>
          {{ store.connectionMode === 'live' ? 'Live' : store.connectionMode === 'connecting' ? 'Verbinde…' : 'Offline' }}
        </span>
      </div>
    </div>

    <ViewSubTabs
      v-model="activeTab"
      :tabs="tabs"
      aria-label="Systemstatus-Bereiche"
    />

    <LogsView v-if="activeTab === 'logs'" embedded />
    <DiagnosticsView v-else embedded />
  </div>
</template>
