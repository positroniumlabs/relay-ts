<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  AUTOMATION_CATEGORY_LABELS,
  NODE_CATALOG,
  type NodeTypeDef,
} from './node-catalog';

defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'select', item: NodeTypeDef): void;
}>();

const query = ref('');
const categoryFilter = ref<'all' | NodeTypeDef['category']>('all');

const categories: NodeTypeDef['category'][] = ['trigger', 'flow', 'action'];

const grouped = computed(() => {
  const q = query.value.trim().toLowerCase();
  return categories
    .filter((cat) => categoryFilter.value === 'all' || categoryFilter.value === cat)
    .map((cat) => ({
      category: cat,
      title: AUTOMATION_CATEGORY_LABELS[cat],
      items: NODE_CATALOG.filter((item) => {
        if (item.category !== cat) return false;
        if (!q) return true;
        return (
          item.label.toLowerCase().includes(q) ||
          item.domainBadge.toLowerCase().includes(q) ||
          item.type.toLowerCase().includes(q)
        );
      }),
    }))
    .filter((group) => group.items.length > 0);
});
</script>

<template>
  <div v-if="open" class="node-catalog-modal" @click.self="emit('close')">
    <div class="catalog-card">
      <div class="catalog-head">
        <div>
          <h3>Node zum Workflow hinzufügen</h3>
          <p class="catalog-sub">Jeder Domänen-Typ hat eine eigene Kennfarbe und Kategorie-Form.</p>
        </div>
        <button type="button" class="btn-close" aria-label="Schließen" @click="emit('close')">✕</button>
      </div>

      <div class="catalog-toolbar">
        <input
          v-model="query"
          type="search"
          class="catalog-search"
          placeholder="Node oder Domäne suchen…"
          aria-label="Nodes durchsuchen"
        />
        <div class="catalog-filters" role="group" aria-label="Kategorie filtern">
          <button
            type="button"
            class="cat-chip"
            :class="{ active: categoryFilter === 'all' }"
            @click="categoryFilter = 'all'"
          >
            Alle
          </button>
          <button
            v-for="cat in categories"
            :key="cat"
            type="button"
            class="cat-chip"
            :class="[{ active: categoryFilter === cat }, `is-${cat}`]"
            @click="categoryFilter = cat"
          >
            {{ cat === 'trigger' ? 'Trigger' : cat === 'flow' ? 'Logik' : 'Aktionen' }}
          </button>
        </div>
      </div>

      <div class="catalog-groups">
        <section v-for="group in grouped" :key="group.category" class="catalog-group">
          <h4 class="catalog-group-title" :class="`is-${group.category}`">
            {{ group.title }}
          </h4>
          <div class="catalog-grid">
            <button
              v-for="item in group.items"
              :key="item.type"
              type="button"
              class="catalog-item"
              :class="`is-${item.category}`"
              :style="{
                '--node-color': item.color,
                '--node-soft': item.softColor,
              }"
              @click="emit('select', item)"
            >
              <div class="item-icon">
                <span>{{ item.icon }}</span>
              </div>
              <div class="item-details">
                <strong>{{ item.label }}</strong>
                <div class="item-badges">
                  <span class="item-domain">{{ item.domainBadge }}</span>
                  <span class="item-category">{{ item.categoryLabel }}</span>
                </div>
              </div>
            </button>
          </div>
        </section>
        <p v-if="grouped.length === 0" class="catalog-empty">Keine passenden Nodes gefunden.</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.node-catalog-modal {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.72);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 100;
}
.catalog-card {
  width: min(720px, calc(100vw - 24px));
  max-height: calc(100vh - 36px);
  display: flex;
  flex-direction: column;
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
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 12px;
}
.catalog-head h3 {
  margin: 0;
  font-size: 16px;
}
.catalog-sub {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--text-muted);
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
.catalog-toolbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}
.catalog-search {
  flex: 1 1 200px;
  min-width: 0;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  padding: 6px 10px;
  color: var(--text);
  font-size: 12.5px;
}
.catalog-filters {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}
.cat-chip {
  border: 1px solid var(--border);
  background: var(--surface-2);
  color: var(--text-muted);
  border-radius: var(--radius-pill);
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.cat-chip.active {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.catalog-groups {
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding-right: 4px;
}
.catalog-group-title {
  margin: 0 0 8px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-dim);
}
.catalog-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
@media (max-width: 640px) {
  .catalog-grid {
    grid-template-columns: 1fr;
  }
}
.catalog-item {
  display: flex;
  align-items: center;
  gap: 12px;
  text-align: left;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-left: 4px solid var(--node-color);
  padding: 10px 12px;
  border-radius: var(--radius-control);
  cursor: pointer;
  transition: transform 0.1s, background 0.1s, border-color 0.1s;
}
.catalog-item.is-flow {
  border-style: dashed;
  border-left-style: solid;
}
.catalog-item:hover {
  background: var(--surface-hover);
  border-color: var(--node-color);
  transform: translateY(-1px);
}
.item-icon {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-control);
  background: var(--node-soft);
  border: 1.5px solid var(--node-color);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 16px;
  flex-shrink: 0;
}
.catalog-item.is-trigger .item-icon {
  border-radius: 999px;
}
.item-details {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.item-details strong {
  font-size: 12.5px;
  color: var(--text-strong);
}
.item-badges {
  display: flex;
  align-items: center;
  gap: 6px;
}
.item-domain {
  font-size: 10px;
  font-weight: 700;
  color: var(--node-color);
  font-family: var(--mono);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.item-category {
  font-size: 10px;
  color: var(--text-dim);
  background: var(--surface-3);
  border-radius: var(--radius-pill);
  padding: 1px 6px;
}
.catalog-empty {
  text-align: center;
  color: var(--text-dim);
  padding: 20px;
  font-size: 13px;
}
</style>
