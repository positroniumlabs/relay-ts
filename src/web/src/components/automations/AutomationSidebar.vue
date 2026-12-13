<script setup lang="ts">
import { computed, ref } from 'vue';
import type { AutomationWorkflow } from '@/src/api/types';

const props = defineProps<{
  workflows: AutomationWorkflow[];
  activeWorkflowId: string | null;
}>();

const emit = defineEmits<{
  (e: 'select', wf: AutomationWorkflow): void;
  (e: 'create'): void;
  (e: 'toggle', wf: AutomationWorkflow): void;
  (e: 'duplicate', wf: AutomationWorkflow): void;
  (e: 'delete', wf: AutomationWorkflow): void;
}>();

const search = ref('');

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase();
  if (!q) return props.workflows;
  return props.workflows.filter(
    (w) => w.name.toLowerCase().includes(q) || (w.description ?? '').toLowerCase().includes(q),
  );
});
</script>

<template>
  <aside class="wf-sidebar" aria-label="Workflows">
    <div class="wf-sidebar-head">
      <input
        v-model="search"
        type="search"
        class="wf-search"
        placeholder="Workflows filtern…"
        aria-label="Workflows filtern"
      />
      <button type="button" class="btn btn-primary btn-sm" @click="emit('create')">
        + Neu
      </button>
    </div>

    <div class="wf-list">
      <div
        v-for="wf in filtered"
        :key="wf.id"
        class="wf-item"
        :class="{ 'is-selected': activeWorkflowId === wf.id }"
        @click="emit('select', wf)"
      >
        <div class="wf-item-top">
          <strong class="wf-item-name">{{ wf.name }}</strong>
          <button
            type="button"
            class="wf-toggle"
            :class="{ 'is-on': wf.enabled }"
            :aria-label="`${wf.name} ${wf.enabled ? 'pausieren' : 'aktivieren'}`"
            @click.stop="emit('toggle', wf)"
          ></button>
        </div>
        <div class="wf-item-meta">
          <span>{{ wf.nodes.length }} Nodes · {{ wf.executionCount }}×</span>
          <div class="wf-item-actions" @click.stop>
            <button type="button" class="wf-mini-btn" title="Duplizieren" @click="emit('duplicate', wf)">⧉</button>
            <button
              type="button"
              class="wf-mini-btn is-danger"
              title="Löschen"
              @click="emit('delete', wf)"
            >
              🗑
            </button>
          </div>
        </div>
      </div>
      <p v-if="filtered.length === 0" class="wf-empty">Keine Workflows gefunden.</p>
    </div>
  </aside>
</template>

<style scoped>
.wf-sidebar {
  width: 270px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-right: 1px solid var(--glass-border);
  overflow-y: auto;
  z-index: 22;
}

.wf-sidebar-head {
  display: flex;
  gap: 6px;
}

.wf-search {
  flex: 1;
  min-width: 0;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text);
  padding: 6px 9px;
  font-size: 12px;
}

.wf-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.wf-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px;
  border-radius: var(--radius-card);
  border: 1px solid var(--border);
  background: var(--surface-2);
  cursor: pointer;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.wf-item:hover {
  border-color: var(--border-strong);
}
.wf-item.is-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.wf-item-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.wf-item-name {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text-strong);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.wf-toggle {
  position: relative;
  width: 32px;
  height: 18px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  background: var(--surface-3);
  cursor: pointer;
  flex-shrink: 0;
}
.wf-toggle::after {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: var(--on-accent);
  transition: transform 0.16s ease;
}
.wf-toggle.is-on {
  background: var(--accent);
  border-color: transparent;
}
.wf-toggle.is-on::after {
  transform: translateX(14px);
  background: var(--on-accent);
}

.wf-item-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-family: var(--mono);
  color: var(--text-dim);
}
.wf-item-actions {
  display: flex;
  gap: 4px;
}
.wf-mini-btn {
  border: 1px solid var(--border);
  background: var(--surface-1);
  color: var(--text-muted);
  border-radius: var(--radius-control);
  padding: 2px 6px;
  font-size: 11px;
  cursor: pointer;
}
.wf-mini-btn:hover {
  color: var(--text-strong);
  border-color: var(--border-strong);
}
.wf-mini-btn.is-danger:hover {
  color: var(--danger);
  border-color: var(--danger-border);
}
.wf-empty {
  color: var(--text-dim);
  font-size: 12px;
  text-align: center;
  padding: 16px 8px;
}

@media (max-width: 1024px) {
  .wf-sidebar {
    position: absolute;
    top: 0;
    left: 0;
    bottom: 0;
    width: min(290px, 86vw);
    box-shadow: var(--elev-3);
  }
}
</style>
