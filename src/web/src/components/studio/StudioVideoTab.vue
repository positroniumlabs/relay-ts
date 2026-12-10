<script setup lang="ts">
import ToggleField from '@/src/components/ToggleField.vue';
import type { VideoLayout } from '@/src/api/types';
import type { PreviewAspect } from '@/src/overlay-studio';

defineProps<{
  videoLayout: VideoLayout;
  previewAspect: PreviewAspect;
  previewAspects: { value: PreviewAspect; label: string }[];
  panelId: string;
  tabId: string;
}>();

defineEmits<{
  (e: 'update:previewAspect', val: PreviewAspect): void;
  (e: 'reset'): void;
}>();
</script>

<template>
  <div
    :id="panelId"
    role="tabpanel"
    :aria-labelledby="tabId"
    tabindex="0"
    class="studio-body"
  >
    <ToggleField
      v-model="videoLayout.enabled"
      label="Video-Layout"
    />
    <p class="field-hint">
      Gilt für Quelle, Screens und lokale Videos.
    </p>
    <div class="studio-grid">
      <div class="field">
        <label for="studio-video-scale">Größe (%)</label>
        <input
          id="studio-video-scale"
          v-model.number="videoLayout.scale"
          type="range"
          min="50"
          max="400"
          step="1"
          @input="videoLayout.enabled = true"
        />
        <p class="field-hint mono">{{ videoLayout.scale }} %</p>
      </div>
      <div class="field">
        <label for="studio-video-pos-x">X-Position (%)</label>
        <input
          id="studio-video-pos-x"
          v-model.number="videoLayout.position_x"
          type="range"
          min="0"
          max="100"
          step="1"
          @input="videoLayout.enabled = true"
        />
        <p class="field-hint mono">{{ videoLayout.position_x }} %</p>
      </div>
      <div class="field">
        <label for="studio-video-pos-y">Y-Position (%)</label>
        <input
          id="studio-video-pos-y"
          v-model.number="videoLayout.position_y"
          type="range"
          min="0"
          max="100"
          step="1"
          @input="videoLayout.enabled = true"
        />
        <p class="field-hint mono">{{ videoLayout.position_y }} %</p>
      </div>
      <div class="field">
        <label for="studio-video-preview-aspect">Vorschau-Quellformat</label>
        <select
          id="studio-video-preview-aspect"
          :value="previewAspect"
          @change="$emit('update:previewAspect', ($event.target as HTMLSelectElement).value as PreviewAspect)"
        >
          <option v-for="aspect in previewAspects" :key="aspect.value" :value="aspect.value">
            {{ aspect.label }}
          </option>
        </select>
        <p class="field-hint">Nur für die Studio-Vorschau relevant.</p>
      </div>
    </div>
    <p v-if="videoLayout.scale === 100" class="field-hint">
      Hinweis: Bei 100 % füllt das Video volle Kante – zum freien Verschieben in X/Y zuerst über den Griff unten rechts oder den Regler skalieren (z. B. 80 % oder 120 %).
    </p>
    <div class="actions" style="display: flex; flex-wrap: wrap; gap: 6px; align-items: center">
      <button
        v-for="preset in [65, 80, 100, 125, 150]"
        :key="preset"
        type="button"
        class="btn btn-sm"
        :class="videoLayout.enabled && videoLayout.scale === preset ? 'btn-primary' : 'btn-ghost'"
        @click="videoLayout.enabled = true; videoLayout.scale = preset"
      >
        {{ preset }} %
      </button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('reset')">
        100 % zentriert
      </button>
    </div>
  </div>
</template>
