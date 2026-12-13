<script setup lang="ts">
import type { WorkflowExecutionLog } from '@/src/api/types';

defineProps<{
  executions: WorkflowExecutionLog[];
}>();
</script>

<template>
  <section class="executions-area">
    <div v-if="executions.length === 0" class="empty-state">
      <p>Noch keine Workflow-Ausführungen protokolliert.</p>
    </div>
    <div v-else class="executions-list">
      <div
        v-for="exec in executions"
        :key="exec.id"
        class="execution-card"
        :class="`is-${exec.status}`"
      >
        <div class="exec-head">
          <span class="status-indicator"></span>
          <strong>{{ exec.status === 'success' ? 'Erfolgreich' : 'Fehlgeschlagen' }}</strong>
          <span class="exec-time">{{ new Date(exec.startedAt).toLocaleTimeString() }}</span>
        </div>
        <div class="exec-meta">
          <span>Ausgeführte Nodes: {{ exec.executedNodeIds.length }}</span>
          <span v-if="exec.error" class="exec-error">{{ exec.error }}</span>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.executions-area {
  padding: 24px;
  overflow-y: auto;
  flex: 1;
}
.execution-card {
  background: var(--surface-3);
  border: 1px solid var(--border-strong);
  border-left-width: 4px;
  border-radius: var(--radius-control);
  padding: 14px 18px;
  margin-bottom: 12px;
}
.execution-card.is-success {
  border-left-color: var(--success);
}
.execution-card.is-failed {
  border-left-color: var(--danger);
}
.exec-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
}
.exec-time {
  font-size: 12px;
  color: var(--text-muted);
  margin-left: auto;
}
.exec-meta {
  font-size: 12px;
  color: var(--text-muted);
}
.exec-error {
  display: block;
  color: var(--tally-red);
  margin-top: 4px;
}
</style>
