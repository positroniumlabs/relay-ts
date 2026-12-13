<script setup lang="ts">
import { ref } from 'vue';
import type { OverlayScene } from '@/src/api/types';

defineProps<{
  scenes: OverlayScene[];
  activeSceneId: string | null;
  selectedSceneId: string;
  sceneBusy: boolean;
  layoutMode: string;
}>();

const emit = defineEmits<{
  (e: 'update:selectedSceneId', id: string): void;
  (e: 'activate', id: string): void;
  (e: 'overwrite'): void;
  (e: 'remove'): void;
  (e: 'create', name: string): void;
  (e: 'quickMode', mode: 'glass_minimal' | 'ultra_clean' | 'standard'): void;
}>();

const newSceneName = ref('');

function submitCreate(): void {
  const name = newSceneName.value.trim();
  if (!name) return;
  emit('create', name);
  newSceneName.value = '';
}
</script>

<template>
  <section class="card" style="padding: 12px 14px; margin-bottom: 12px">
    <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end">
      <div class="field" style="flex: 1 1 180px; margin: 0">
        <label for="studio-scene-select">Gespeicherte Szene</label>
        <select
          id="studio-scene-select"
          :value="selectedSceneId"
          :disabled="sceneBusy || scenes.length === 0"
          @change="emit('update:selectedSceneId', ($event.target as HTMLSelectElement).value)"
        >
          <option value="" disabled>{{ scenes.length ? 'Szene wählen…' : 'Noch keine Szenen' }}</option>
          <option v-for="scene in scenes" :key="scene.id" :value="scene.id">
            {{ scene.name }}{{ scene.id === activeSceneId ? ' (aktiv)' : '' }}
          </option>
        </select>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 6px; align-items: center">
        <span class="muted small">Design:</span>
        <button
          type="button"
          class="btn btn-sm"
          :class="layoutMode === 'glass_minimal' ? 'btn-primary' : 'btn-ghost'"
          @click="emit('quickMode', 'glass_minimal')"
        >
          Glass Minimal
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :class="layoutMode === 'ultra_clean' ? 'btn-primary' : 'btn-ghost'"
          @click="emit('quickMode', 'ultra_clean')"
        >
          Ultra Clean
        </button>
        <button
          type="button"
          class="btn btn-sm"
          :class="layoutMode === 'standard' ? 'btn-primary' : 'btn-ghost'"
          @click="emit('quickMode', 'standard')"
        >
          Standard
        </button>
      </div>
      <div style="display: flex; flex-wrap: wrap; gap: 6px">
        <button
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="sceneBusy || !selectedSceneId"
          @click="emit('activate', selectedSceneId)"
        >
          Aktivieren
        </button>
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          :disabled="sceneBusy || !selectedSceneId"
          @click="emit('overwrite')"
        >
          Überschreiben
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="sceneBusy || !selectedSceneId"
          @click="emit('remove')"
        >
          Löschen
        </button>
      </div>
      <form style="display: flex; flex: 1 1 220px; gap: 6px; align-items: flex-end" @submit.prevent="submitCreate">
        <div class="field" style="flex: 1; margin: 0">
          <label for="studio-scene-name">Neue Szene</label>
          <input
            id="studio-scene-name"
            v-model="newSceneName"
            type="text"
            maxlength="80"
            placeholder="z. B. Gaming 16:9"
          />
        </div>
        <button type="submit" class="btn btn-secondary btn-sm" :disabled="sceneBusy || !newSceneName.trim()">
          Als Szene speichern
        </button>
      </form>
    </div>
  </section>
</template>
