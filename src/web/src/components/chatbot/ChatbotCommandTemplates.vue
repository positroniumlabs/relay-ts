<script setup lang="ts">
import { computed, ref } from 'vue';
import type {
  ChatbotBuiltInCommandId,
  ChatbotCommandAliases,
} from '../../../../shared/chatbot-commands.js';
import {
  CHATBOT_MESSAGE_TEMPLATES,
  CHATBOT_TEMPLATE_GROUPS,
  previewChatbotMessage,
  type ChatbotMessageTemplateDef,
  type ChatbotMessageTemplateId,
  type ChatbotMessageTemplates,
  type ChatbotTemplateGroupId,
} from '../../../../shared/chatbot-templates.js';

const templates = defineModel<ChatbotMessageTemplates>({ required: true });
const props = defineProps<{
  currency: string;
  prefix: string;
  aliases?: ChatbotCommandAliases;
  command: (id: ChatbotBuiltInCommandId) => string;
}>();

const search = ref('');
const activeGroup = ref<'all' | ChatbotTemplateGroupId>('all');
const inputRefs = new Map<ChatbotMessageTemplateId, HTMLInputElement>();

function setInputRef(id: ChatbotMessageTemplateId, el: unknown) {
  if (el instanceof HTMLInputElement) {
    inputRefs.set(id, el);
  } else {
    inputRefs.delete(id);
  }
}

function isCustomized(def: ChatbotMessageTemplateDef): boolean {
  const val = templates.value[def.id]?.trim();
  return Boolean(val && val !== def.defaultText);
}

const customizedCount = computed(() =>
  CHATBOT_MESSAGE_TEMPLATES.filter((def) => isCustomized(def)).length,
);

const groupedTemplates = computed(() => {
  const query = search.value.trim().toLowerCase();
  return CHATBOT_TEMPLATE_GROUPS.filter(
    (group) => activeGroup.value === 'all' || activeGroup.value === group.id,
  )
    .map((group) => {
      const items = CHATBOT_MESSAGE_TEMPLATES.filter((def) => {
        if (def.group !== group.id) return false;
        if (!query) return true;
        const cmd = props.command(def.commandId).toLowerCase();
        const current = (templates.value[def.id] ?? '').toLowerCase();
        return (
          def.label.toLowerCase().includes(query) ||
          def.id.toLowerCase().includes(query) ||
          cmd.includes(query) ||
          def.defaultText.toLowerCase().includes(query) ||
          current.includes(query) ||
          def.placeholders.some(
            (p) => p.key.toLowerCase().includes(query) || p.label.toLowerCase().includes(query),
          )
        );
      });
      return { ...group, items };
    })
    .filter((group) => group.items.length > 0);
});

function updateValue(id: ChatbotMessageTemplateId, value: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    delete templates.value[id];
  } else {
    templates.value[id] = value;
  }
}

function resetOne(id: ChatbotMessageTemplateId) {
  delete templates.value[id];
}

function resetAll() {
  if (
    customizedCount.value === 0 ||
    !window.confirm('Alle angepassten Bot-Nachrichten auf die Standardtexte zurücksetzen?')
  ) {
    return;
  }
  for (const def of CHATBOT_MESSAGE_TEMPLATES) {
    delete templates.value[def.id];
  }
}

function insertPlaceholder(def: ChatbotMessageTemplateDef, key: string) {
  const token = `{{${key}}}`;
  const input = inputRefs.get(def.id);
  const current = templates.value[def.id] ?? def.defaultText;
  if (input && typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number') {
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const next = current.slice(0, start) + token + current.slice(end);
    templates.value[def.id] = next.slice(0, 240);
    queueMicrotask(() => {
      input.focus();
      const pos = Math.min(start + token.length, 240);
      input.setSelectionRange(pos, pos);
    });
    return;
  }
  const sep = current && !current.endsWith(' ') ? ' ' : '';
  templates.value[def.id] = `${current}${sep}${token}`.slice(0, 240);
}
</script>

<template>
  <section class="output-templates">
    <article class="card">
      <div class="card-head-row">
        <div>
          <h2>Ausgabe &amp; Bot-Nachrichten</h2>
          <p class="muted small">
            Passe die Antworten der eingebauten Befehle modular an. Leere Felder verwenden automatisch
            den Standardtext.
          </p>
        </div>
        <div class="head-actions">
          <span class="pill" :class="{ accent: customizedCount > 0 }">
            {{ customizedCount }} angepasst
          </span>
          <button
            type="button"
            class="hw-btn sm"
            :disabled="customizedCount === 0"
            @click="resetAll"
          >
            Alle zurücksetzen
          </button>
        </div>
      </div>

      <div class="toolbar">
        <input
          v-model="search"
          class="hw-input search-input"
          type="search"
          aria-label="Bot-Nachrichten durchsuchen"
          placeholder="Nach Befehl, Titel oder Platzhalter filtern…"
        />
        <div class="group-pills" role="group" aria-label="Kategorie filtern">
          <button
            type="button"
            class="filter-pill"
            :aria-pressed="activeGroup === 'all'"
            @click="activeGroup = 'all'"
          >
            Alle
          </button>
          <button
            v-for="group in CHATBOT_TEMPLATE_GROUPS"
            :key="group.id"
            type="button"
            class="filter-pill"
            :aria-pressed="activeGroup === group.id"
            @click="activeGroup = group.id"
          >
            {{ group.label }}
          </button>
        </div>
      </div>
    </article>

    <p v-if="groupedTemplates.length === 0" class="card muted small">
      Keine passenden Ausgabe-Vorlagen gefunden.
    </p>

    <article v-for="group in groupedTemplates" :key="group.id" class="card">
      <div class="group-head">
        <div>
          <h3>{{ group.label }}</h3>
          <p class="muted small">{{ group.description }}</p>
        </div>
        <span class="muted tiny">{{ group.items.length }} Vorlagen</span>
      </div>

      <div class="template-list">
        <div
          v-for="def in group.items"
          :key="def.id"
          class="template-item"
          :class="{ customized: isCustomized(def) }"
        >
          <div class="template-head">
            <div class="template-title">
              <code class="cmd-badge">{{ command(def.commandId) }}</code>
              <strong>{{ def.label }}</strong>
            </div>
            <div class="template-actions">
              <span v-if="isCustomized(def)" class="pill accent tiny-pill">Angepasst</span>
              <button
                v-if="isCustomized(def)"
                type="button"
                class="hw-btn sm"
                @click="resetOne(def.id)"
              >
                Standard
              </button>
            </div>
          </div>

          <input
            :ref="(el) => setInputRef(def.id, el)"
            :value="templates[def.id] ?? ''"
            class="hw-input template-input"
            maxlength="240"
            :placeholder="def.defaultText"
            :aria-label="`${def.label} (${command(def.commandId)})`"
            @input="updateValue(def.id, ($event.target as HTMLInputElement).value)"
          />

          <div v-if="def.placeholders.length > 0" class="placeholders">
            <span class="muted tiny">Platzhalter:</span>
            <button
              v-for="ph in def.placeholders"
              :key="ph.key"
              type="button"
              class="ph-chip"
              :title="`${ph.label} (z. B. ${ph.sample})`"
              @click="insertPlaceholder(def, ph.key)"
            >
              + &#123;&#123;{{ ph.key }}&#125;&#125;
            </button>
          </div>

          <div class="preview-line">
            <span class="muted tiny">Vorschau:</span>
            <span>{{ previewChatbotMessage(def.id, templates[def.id], { currency, prefix, aliases }) }}</span>
          </div>
        </div>
      </div>
    </article>
  </section>
</template>

<style scoped>
.output-templates {
  display: grid;
  gap: 14px;
}

.card {
  background: var(--surface, #141923);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.16));
  border-radius: var(--radius-card, 3px);
  padding: 14px 16px;
  display: grid;
  gap: 12px;
  min-width: 0;
}

.card-head-row,
.group-head,
.template-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  flex-wrap: wrap;
}

.head-actions,
.template-actions,
.template-title {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

h2 {
  margin: 0 0 4px;
  font-size: 0.95rem;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

h3 {
  margin: 0 0 2px;
  font-size: 0.9rem;
}

p {
  margin: 0;
}

.toolbar {
  display: grid;
  gap: 10px;
}

.search-input {
  max-width: 420px;
}

.group-pills {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.filter-pill {
  background: var(--bg-soft);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  border-radius: var(--radius-control, 3px);
  color: var(--text-muted);
  padding: 5px 10px;
  font-size: 0.78rem;
  cursor: pointer;
}

.filter-pill[aria-pressed='true'] {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}

.template-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 420px), 1fr));
  gap: 10px;
}

.template-item {
  background: var(--surface-2);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.14));
  border-radius: var(--radius-control, 3px);
  padding: 10px;
  display: grid;
  gap: 8px;
  min-width: 0;
}

.template-item.customized {
  border-color: var(--accent-border, rgba(59, 130, 246, 0.5));
}

.cmd-badge {
  background: rgba(59, 130, 246, 0.14);
  color: var(--accent-text, #93c5fd);
  border: 1px solid rgba(59, 130, 246, 0.35);
  border-radius: var(--radius-pill, 3px);
  padding: 2px 6px;
  font-size: 0.75rem;
}

.template-input {
  width: 100%;
  min-width: 0;
}

.placeholders {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}

.ph-chip {
  background: var(--bg-soft);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  border-radius: var(--radius-pill, 3px);
  color: var(--text-muted);
  padding: 2px 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.72rem;
  cursor: pointer;
}

.ph-chip:hover {
  border-color: var(--accent-border);
  color: var(--text);
}

.preview-line {
  background: var(--bg-soft);
  border-radius: var(--radius-control, 3px);
  padding: 6px 8px;
  font-size: 0.78rem;
  display: flex;
  gap: 6px;
  align-items: baseline;
  flex-wrap: wrap;
  overflow-wrap: anywhere;
}

.tiny-pill {
  font-size: 0.65rem;
  padding: 1px 5px;
}

.muted {
  color: var(--text-muted, #94a3b8);
}

.small {
  font-size: 0.8rem;
}

.tiny {
  font-size: 0.7rem;
}
</style>
