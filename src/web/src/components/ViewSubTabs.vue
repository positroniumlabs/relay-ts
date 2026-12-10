<script setup lang="ts" generic="T extends string = string">
export interface ViewSubTabItem<K extends string = string> {
  id: K;
  label: string;
  badge?: string | number;
  dirty?: boolean;
}

const props = defineProps<{
  tabs: readonly ViewSubTabItem<T>[];
  modelValue: T;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', id: T): void;
}>();

function onKeydown(event: KeyboardEvent): void {
  const index = props.tabs.findIndex((t) => t.id === props.modelValue);
  if (index === -1) return;
  let nextIndex: number | null = null;
  if (event.key === 'ArrowRight') nextIndex = (index + 1) % props.tabs.length;
  else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + props.tabs.length) % props.tabs.length;
  else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = props.tabs.length - 1;
  if (nextIndex === null) return;
  event.preventDefault();
  const next = props.tabs[nextIndex];
  if (!next) return;
  emit('update:modelValue', next.id);
  const root = (event.currentTarget as HTMLElement | null)?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
  root?.[nextIndex]?.focus();
}
</script>

<template>
  <div class="logs-mode-tabs" role="tablist" @keydown="onKeydown">
    <button
      v-for="tab in tabs"
      :key="tab.id"
      type="button"
      role="tab"
      class="chip"
      :class="{ 'is-active': modelValue === tab.id }"
      :aria-selected="modelValue === tab.id"
      :tabindex="modelValue === tab.id ? 0 : -1"
      @click="$emit('update:modelValue', tab.id)"
    >
      <span>{{ tab.label }}</span>
      <span v-if="tab.badge !== undefined" class="muted small mono">({{ tab.badge }})</span>
      <span v-if="tab.dirty" class="settings-jump-dot" aria-hidden="true"></span>
    </button>
  </div>
</template>
