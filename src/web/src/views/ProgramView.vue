<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import ViewSubTabs, { type ViewSubTabItem } from '@/src/components/ViewSubTabs.vue';
import SchedulesView from '@/src/views/SchedulesView.vue';
import AutomationsView from '@/src/views/AutomationsView.vue';

type ProgramTab = 'schedules' | 'automations';

const route = useRoute();
const router = useRouter();

const activeTab = computed<ProgramTab>({
  get: () => (route.query.view === 'automations' ? 'automations' : 'schedules'),
  set: (next) => {
    void router.replace({
      path: '/schedules',
      query: next === 'schedules' ? {} : { view: next },
    });
  },
});

const tabs: readonly ViewSubTabItem[] = [
  { id: 'schedules', label: 'Zeitplan' },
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

    <SchedulesView v-if="activeTab === 'schedules'" embedded />
    <AutomationsView v-else />
  </div>
</template>
