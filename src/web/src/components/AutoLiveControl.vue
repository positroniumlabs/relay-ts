<script setup lang="ts">
import { useAutoLive } from '@/src/composables/useAutoLive';

defineProps<{
  compact?: boolean;
}>();

const {
  autoLiveReady,
  autoLiveSaving,
  autoLiveActive,
  autoLivePartial,
  isAssistMode,
  preferredMode,
  automationState,
  autoLiveModeBadge,
  setAutoLiveEnabled,
  setAutoLiveMode,
} = useAutoLive();

const MODES = [
  { id: 'off' as const, label: 'AUS', title: 'AutoLive deaktivieren' },
  {
    id: 'assist' as const,
    label: 'ASSIST',
    title: 'Assist: Nur automatisch wechseln & YouTube-Metadaten aktualisieren (kein Auto-Start/Stop)',
  },
  {
    id: 'semi' as const,
    label: 'HALB',
    title: 'Halbautomatisch: Startet bei Leerlauf automatisch, wechselt nach Prio & pflegt YouTube-Metadaten',
  },
  {
    id: 'full' as const,
    label: 'VOLL',
    title: 'Vollautomatisch: Startet automatisch, wechselt nach Prio, pflegt YouTube & beendet bei Leerlauf',
  },
];
</script>

<template>
  <div
    class="autolive-unit"
    :class="{
      'is-compact': compact,
      'is-active': autoLiveActive,
      'is-assist': isAssistMode,
      'is-fallback': Boolean(automationState?.assist_fallback_active),
      'is-partial': autoLivePartial,
    }"
    role="group"
    aria-label="AUTOLIVE-Modus Steuerung"
    :title="
      isAssistMode
        ? 'AUTOLIVE ASSIST – automatischer Streamer-Wechsel & YouTube-Metadaten ohne Auto-Start/Stop'
        : autoLiveActive
          ? `AUTOLIVE ist EIN (${autoLiveModeBadge}) – automatische Steuerung aktiv`
          : autoLivePartial
            ? 'AUTOLIVE ist nur teilweise aktiv (Online-Monitor deaktiviert)'
            : 'AUTOLIVE ist AUS – nur manuelle Steuerung'
    "
  >
    <span class="autolive-indicator" role="status" aria-live="polite">
      <span class="autolive-led" aria-hidden="true"></span>
      <span class="autolive-label">AUTOLIVE</span>
      <span v-if="!compact && automationState?.assist_fallback_active" class="autolive-state mono">
        FB
      </span>
    </span>
    <div v-if="compact" class="autolive-btns">
      <button
        type="button"
        class="autolive-btn is-on-btn"
        :class="{ 'is-selected': autoLiveActive }"
        :aria-pressed="autoLiveActive"
        :disabled="autoLiveSaving || !autoLiveReady || autoLiveActive"
        aria-label="AUTOLIVE einschalten"
        @click="setAutoLiveEnabled(true)"
      >
        <span v-if="autoLiveSaving && !autoLiveActive" class="spinner spinner-xs" aria-hidden="true"></span>
        EIN
      </button>
      <button
        type="button"
        class="autolive-btn is-off-btn"
        :class="{ 'is-selected': !autoLiveActive }"
        :aria-pressed="!autoLiveActive"
        :disabled="autoLiveSaving || !autoLiveReady || (!autoLiveActive && !autoLivePartial)"
        aria-label="AUTOLIVE ausschalten"
        @click="setAutoLiveEnabled(false)"
      >
        <span v-if="autoLiveSaving && autoLiveActive" class="spinner spinner-xs" aria-hidden="true"></span>
        AUS
      </button>
    </div>
    <div v-else class="autolive-btns" role="radiogroup" aria-label="AutoLive-Modus">
      <button
        v-for="m in MODES"
        :key="m.id"
        type="button"
        class="autolive-btn"
        :class="[
          m.id === 'off' ? 'is-off-btn' : m.id === 'assist' ? 'is-assist-btn' : 'is-on-btn',
          { 'is-selected': preferredMode === m.id },
        ]"
        :aria-pressed="preferredMode === m.id"
        :disabled="autoLiveSaving || !autoLiveReady || preferredMode === m.id"
        :title="m.title"
        @click="setAutoLiveMode(m.id)"
      >
        {{ m.label }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.autolive-unit {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 3px 4px 3px 9px;
  background: var(--surface-2, #111622);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.22));
  border-radius: var(--radius-control, 3px);
  white-space: nowrap;
  flex-shrink: 0;
}

.autolive-unit.is-active {
  border-color: rgba(34, 197, 94, 0.45);
  background: rgba(20, 83, 45, 0.22);
}

.autolive-unit.is-assist {
  border-color: rgba(59, 130, 246, 0.5);
  background: rgba(30, 58, 138, 0.24);
}

.autolive-unit.is-partial {
  border-color: rgba(245, 158, 11, 0.42);
}

.autolive-indicator {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  color: var(--text-muted, #94a3b8);
}

.autolive-unit.is-active .autolive-indicator {
  color: #ecfdf5;
}

.autolive-led {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #475569;
  flex-shrink: 0;
  transition: background-color 0.15s ease, box-shadow 0.15s ease;
}

.autolive-unit.is-active .autolive-led {
  background: #22c55e;
  box-shadow: 0 0 8px rgba(34, 197, 94, 0.85);
}

.autolive-unit.is-assist .autolive-led {
  background: #3b82f6;
  box-shadow: 0 0 8px rgba(59, 130, 246, 0.85);
}

.autolive-unit.is-partial .autolive-led {
  background: #f59e0b;
  box-shadow: 0 0 6px rgba(245, 158, 11, 0.7);
}

.autolive-state {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: var(--radius-pill, 3px);
  background: rgba(15, 23, 42, 0.6);
  color: var(--text-muted, #94a3b8);
}

.autolive-unit.is-active .autolive-state {
  background: rgba(22, 163, 74, 0.28);
  color: #86efac;
}

.autolive-unit.is-assist .autolive-state {
  background: rgba(37, 99, 235, 0.3);
  color: #93c5fd;
}

.autolive-btns {
  display: inline-flex;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.25));
  border-radius: var(--radius-control, 3px);
  overflow: hidden;
  background: var(--surface-1, #0b0e14);
}

.autolive-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 3px 8px;
  min-width: 36px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  border: none;
  background: transparent;
  color: var(--text-muted, #94a3b8);
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.autolive-btn + .autolive-btn {
  border-left: 1px solid var(--border, rgba(148, 163, 184, 0.2));
}

.autolive-btn:hover:not(:disabled) {
  color: var(--text, #f8fafc);
  background: rgba(255, 255, 255, 0.06);
}

.autolive-btn.is-on-btn.is-selected {
  background: #16a34a;
  color: #ffffff;
}

.autolive-btn.is-assist-btn.is-selected {
  background: #2563eb;
  color: #ffffff;
}

.autolive-unit.is-fallback .autolive-led {
  background: #f59e0b;
  box-shadow: 0 0 8px rgba(245, 158, 11, 0.85);
}

.autolive-btn.is-off-btn.is-selected {
  background: #334155;
  color: #f8fafc;
}

.autolive-btn:disabled {
  cursor: default;
  opacity: 0.9;
}

.autolive-unit.is-compact {
  gap: 6px;
  padding: 2px 3px 2px 7px;
}

.autolive-unit.is-compact .autolive-label {
  font-size: 10px;
}

.autolive-unit.is-compact .autolive-btn {
  padding: 2px 6px;
  min-width: 30px;
  font-size: 10px;
}

.spinner-xs {
  width: 10px;
  height: 10px;
  border-width: 1.5px;
}
</style>
