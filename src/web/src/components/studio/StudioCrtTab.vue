<script setup lang="ts">
import ToggleField from '@/src/components/ToggleField.vue';
import type { CrtOverlay, CrtPreset } from '@/src/api/types';

defineProps<{
  crt: CrtOverlay;
  panelId: string;
  tabId: string;
}>();

const PRESETS: { value: CrtPreset; label: string }[] = [
  { value: 'nvg_green', label: 'NVG Phosphor-Grün' },
  { value: 'amber_crt', label: 'Amber CRT' },
  { value: 'bw_ir', label: 'S/W Infrarot' },
];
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
      v-model="crt.enabled"
      label="CRT Nachtsichtfilter"
    />
    <div class="studio-grid">
      <div class="field">
        <label for="studio-crt-preset">Farbmodus</label>
        <select id="studio-crt-preset" v-model="crt.preset">
          <option v-for="p in PRESETS" :key="p.value" :value="p.value">
            {{ p.label }}
          </option>
        </select>
      </div>
      <div class="field">
        <label for="studio-crt-gain">Aufhellung (Gain)</label>
        <input
          id="studio-crt-gain"
          v-model.number="crt.gain"
          type="range"
          min="0.5"
          max="3"
          step="0.1"
        />
        <p class="field-hint mono">{{ crt.gain.toFixed(1) }}×</p>
      </div>
      <div class="field">
        <label for="studio-crt-gamma">Schatten-Gamma</label>
        <input
          id="studio-crt-gamma"
          v-model.number="crt.gamma"
          type="range"
          min="0.4"
          max="1.5"
          step="0.05"
        />
        <p class="field-hint mono">{{ crt.gamma.toFixed(2) }}</p>
      </div>
      <div class="field">
        <label for="studio-crt-scanlines">CRT-Scanlines</label>
        <input
          id="studio-crt-scanlines"
          v-model.number="crt.scanlines"
          type="range"
          min="0"
          max="1"
          step="0.05"
        />
        <p class="field-hint mono">{{ Math.round(crt.scanlines * 100) }} %</p>
      </div>
      <div class="field">
        <label for="studio-crt-vignette">Vignette</label>
        <input
          id="studio-crt-vignette"
          v-model.number="crt.vignette"
          type="range"
          min="0"
          max="1"
          step="0.05"
        />
        <p class="field-hint mono">{{ Math.round(crt.vignette * 100) }} %</p>
      </div>
      <div class="field">
        <label for="studio-crt-grain">Rauschen (Grain)</label>
        <input
          id="studio-crt-grain"
          v-model.number="crt.grain"
          type="range"
          min="0"
          max="0.4"
          step="0.02"
        />
        <p class="field-hint mono">{{ Math.round(crt.grain * 250) }} %</p>
      </div>
      <div class="field" style="grid-column: 1 / -1">
        <ToggleField
          v-model="crt.osd"
          label="NVG · REC Zeitstempel-OSD anzeigen"
        />
      </div>
    </div>
  </div>
</template>
