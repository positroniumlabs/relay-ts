<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ViewSubTabs, { type ViewSubTabItem } from '@/src/components/ViewSubTabs.vue';
import ProgramPlannerView from '@/src/views/ProgramPlannerView.vue';
import AutomationsView from '@/src/views/AutomationsView.vue';

type ProgramTab = 'plan' | 'automations';

const route = useRoute();
const router = useRouter();

const activeTab = computed<ProgramTab>({
  get: () => {
    if (route.query.view === 'automations') return 'automations';
    return 'plan';
  },
  set: (next) => {
    void router.replace({
      path: '/schedules',
      query: next === 'plan' ? {} : { view: next },
    });
  },
});

const tabs: readonly ViewSubTabItem[] = [
  { id: 'plan', label: 'TV-Programm' },
  { id: 'automations', label: 'Automation & Flows' },
];
</script>

<template>
  <div class="page">
    <div class="page-head">
      <div>
        <h1>Programm &amp; Automation</h1>
      </div>
    </div>

    <ViewSubTabs
      v-model="activeTab"
      :tabs="tabs"
      aria-label="Programm und Automation"
    />

    <ProgramPlannerView v-if="activeTab === 'plan'" />
    <AutomationsView v-else />
  </div>
</template>
