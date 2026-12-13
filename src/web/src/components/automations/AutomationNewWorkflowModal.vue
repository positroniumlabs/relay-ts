<script setup lang="ts">
import { ref } from 'vue';
import type { WorkflowTemplateId } from './node-catalog';

defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'submit', payload: { name: string; description?: string; template: WorkflowTemplateId }): void;
}>();

const name = ref('');
const description = ref('');
const template = ref<WorkflowTemplateId>('failover');

function submit(): void {
  const trimmed = name.value.trim();
  if (!trimmed) return;
  emit('submit', {
    name: trimmed,
    description: description.value.trim() || undefined,
    template: template.value,
  });
  name.value = '';
  description.value = '';
}
</script>

<template>
  <div v-if="open" class="node-catalog-modal" @click.self="emit('close')">
    <div class="catalog-card new-wf-modal">
      <div class="catalog-head">
        <h3>Neuen Workflow erstellen</h3>
        <button type="button" class="btn-close" aria-label="Schließen" @click="emit('close')">✕</button>
      </div>
      <div class="drawer-body">
        <div class="field">
          <label for="new-wf-name">Name</label>
          <input
            id="new-wf-name"
            v-model="name"
            type="text"
            placeholder="z. B. Abend-Show Automation"
          />
        </div>
        <div class="field">
          <label for="new-wf-desc">Beschreibung (optional)</label>
          <input
            id="new-wf-desc"
            v-model="description"
            type="text"
            placeholder="Was soll dieser Workflow tun?"
          />
        </div>
        <div class="field">
          <label for="new-wf-tpl">Vorlage</label>
          <select id="new-wf-tpl" v-model="template">
            <option value="failover">Stream-Failover (Ausfall → Cooldown → Pausenscreen)</option>
            <option value="welcome_chat">Auto-Welcome (Live → Delay → Chat-Nachricht)</option>
            <option value="scene_switch">Szenen-Automatik (Status → Bedingung → Szene)</option>
            <option value="empty">Leerer Workflow</option>
          </select>
        </div>
        <div class="row-actions" style="justify-content: flex-end; margin-top: 16px;">
          <button type="button" class="btn btn-secondary btn-sm" @click="emit('close')">
            Abbrechen
          </button>
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="!name.trim()"
            @click="submit"
          >
            Erstellen
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.node-catalog-modal {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}
.catalog-card {
  width: min(460px, calc(100vw - 24px));
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border: 1px solid var(--glass-border);
  border-top-color: var(--border-top);
  border-radius: var(--radius-card);
  padding: 20px;
  box-shadow: var(--elev-3);
}
.catalog-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 16px;
}
.btn-close {
  background: transparent;
  border: 1px solid var(--border);
  color: var(--text-muted);
  border-radius: var(--radius-control);
  width: 28px;
  height: 28px;
  cursor: pointer;
}
.drawer-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
</style>
