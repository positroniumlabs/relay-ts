<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  BroadcastMetadataPreview,
  BroadcastTemplateSettings,
  DescriptionModuleConfig,
  Streamer,
  TitleModuleConfig,
} from '@/src/api/types';

const props = defineProps<{
  modelValue: BroadcastTemplateSettings;
  streamers: Streamer[];
  saving?: boolean;
  timestampInterval: number | null;
}>();

const emit = defineEmits<{
  (e: 'update:modelValue', value: BroadcastTemplateSettings): void;
  (e: 'save'): void;
}>();

const TITLE_TOKENS = [
  '{streamer}',
  '{handle}',
  '{tiktok_title}',
  '{date}',
  '{time}',
  '{weekday}',
];

const DESC_TOKENS = [
  '{streamer}',
  '{handle}',
  '{tiktok_url}',
  '{tiktok_title}',
  '{streamer_note}',
  '{date}',
  '{time}',
  '{weekday}',
];

const KIND_LABELS: Record<DescriptionModuleConfig['kind'], string> = {
  intro: 'Einleitung',
  streamer_info: 'Stream-Details',
  streamer_note: 'Streamer-Hinweis',
  timestamps: 'Zeitstempel',
  links: 'Links',
  hashtags: 'Hashtags',
  custom: 'Eigener Block',
};

const previewStreamerId = ref(props.streamers.find((s) => s.enabled)?.id ?? '');
const previewTiktokTitle = ref('Abend-Stream mit der Community');
const preview = ref<BroadcastMetadataPreview | null>(null);
const previewError = ref('');
const previewLoading = ref(false);
const slatePreviewUrl = ref('');
const slatePreviewLoading = ref(false);
const activeTitleIndex = ref<number | null>(null);
const activeDescIndex = ref<number | null>(null);

let previewTimer: ReturnType<typeof setTimeout> | null = null;

function cloneTemplate(src: BroadcastTemplateSettings): BroadcastTemplateSettings {
  return {
    title_separator: src.title_separator,
    title_modules: src.title_modules.map((m) => ({ ...m })),
    description_modules: src.description_modules.map((m) => ({ ...m })),
  };
}

function updateTemplate(mutator: (draft: BroadcastTemplateSettings) => void): void {
  const next = cloneTemplate(props.modelValue);
  mutator(next);
  emit('update:modelValue', next);
}

function moveItem<T>(list: T[], index: number, delta: -1 | 1): void {
  const target = index + delta;
  if (target < 0 || target >= list.length) return;
  const [item] = list.splice(index, 1);
  if (item) list.splice(target, 0, item);
}

function addTitleModule(): void {
  updateTemplate((draft) => {
    if (draft.title_modules.length >= 12) return;
    const idx = draft.title_modules.length + 1;
    draft.title_modules.push({
      id: `mod_${Date.now()}_${idx}`,
      label: `Baustein ${idx}`,
      enabled: true,
      value: '{streamer}',
    });
  });
}

function removeTitleModule(index: number): void {
  updateTemplate((draft) => {
    draft.title_modules.splice(index, 1);
  });
}

function insertTitleToken(token: string): void {
  const idx =
    activeTitleIndex.value !== null && activeTitleIndex.value < props.modelValue.title_modules.length
      ? activeTitleIndex.value
      : 0;
  if (!props.modelValue.title_modules[idx]) return;
  updateTemplate((draft) => {
    const mod = draft.title_modules[idx];
    if (!mod) return;
    mod.value = mod.value ? `${mod.value} ${token}` : token;
  });
}

function addDescriptionModule(timestamps = false): void {
  updateTemplate((draft) => {
    if (draft.description_modules.length >= 20) return;
    const idx = draft.description_modules.length + 1;
    draft.description_modules.push({
      id: `block_${Date.now()}_${idx}`,
      label: timestamps ? 'Zeitstempel' : `Block ${idx}`,
      enabled: true,
      kind: timestamps ? 'timestamps' : 'custom',
      content: '',
    });
  });
}

function removeDescriptionModule(index: number): void {
  updateTemplate((draft) => {
    draft.description_modules.splice(index, 1);
  });
}

function insertDescToken(token: string): void {
  const idx =
    activeDescIndex.value !== null &&
    activeDescIndex.value < props.modelValue.description_modules.length
      ? activeDescIndex.value
      : 0;
  if (!props.modelValue.description_modules[idx]) return;
  updateTemplate((draft) => {
    const mod = draft.description_modules[idx];
    if (!mod || mod.kind === 'timestamps') return;
    mod.content = mod.content ? `${mod.content}${mod.content.endsWith('\n') ? '' : ' '}${token}` : token;
  });
}

function resetDefaults(): void {
  emit('update:modelValue', {
    title_separator: ' · ',
    title_modules: [
      { id: 'streamer', label: 'Streamer-Name', enabled: true, value: '{streamer}' },
      { id: 'tiktok_title', label: 'TikTok-Titel', enabled: true, value: '{tiktok_title}' },
      { id: 'badge', label: 'LIVE-Tag', enabled: true, value: 'LIVE' },
      { id: 'date', label: 'Datum', enabled: false, value: '{date}' },
    ],
    description_modules: [
      {
        id: 'intro',
        label: 'Einleitung',
        enabled: true,
        kind: 'intro',
        content: 'Willkommen im Live-Restream von {streamer} (@{handle})!',
      },
      {
        id: 'streamer_info',
        label: 'Stream-Details',
        enabled: true,
        kind: 'streamer_info',
        content: 'TikTok-Titel: {tiktok_title}\nKanal: {tiktok_url}\nGestartet am {date} um {time} Uhr',
      },
      {
        id: 'streamer_note',
        label: 'Streamer-Hinweis',
        enabled: true,
        kind: 'streamer_note',
        content: '{streamer_note}',
      },
      {
        id: 'hashtags',
        label: 'Hashtags',
        enabled: true,
        kind: 'hashtags',
        content: '#tiktoklive #livestream #{handle_clean}',
      },
    ],
  });
}

async function refreshPreview(): Promise<void> {
  previewLoading.value = true;
  previewError.value = '';
  try {
    preview.value = await api.youtube.previewMetadata({
      streamer_id: previewStreamerId.value || undefined,
      tiktok_title: previewTiktokTitle.value,
      template: props.modelValue,
    });
  } catch (err) {
    previewError.value = errorMessage(err);
  } finally {
    previewLoading.value = false;
  }
}

function schedulePreview(): void {
  if (previewTimer) clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    void refreshPreview();
  }, 220);
}

const activeStreamerChoices = computed(() =>
  props.streamers.filter((s) => s.enabled),
);

watch(
  () => [props.modelValue, previewStreamerId.value, previewTiktokTitle.value],
  () => schedulePreview(),
  { deep: true },
);

onMounted(() => {
  void refreshPreview();
});

// Only a streamer change requires a new thumbnail.
watch(previewStreamerId, async (id, _, onCleanup) => {
  let active = true;
  onCleanup(() => {
    active = false;
    if (slatePreviewUrl.value) URL.revokeObjectURL(slatePreviewUrl.value);
    slatePreviewUrl.value = '';
  });
  slatePreviewLoading.value = true;
  try {
    const blob = await api.youtube.previewThumbnailSlate({ streamer_id: id || undefined });
    if (active) slatePreviewUrl.value = URL.createObjectURL(blob);
  } catch {
    // Metadata can still be previewed independently.
  } finally {
    if (active) slatePreviewLoading.value = false;
  }
}, { immediate: true });

onUnmounted(() => {
  if (previewTimer) clearTimeout(previewTimer);
});

function setTitleModuleField(
  index: number,
  patch: Partial<TitleModuleConfig>,
): void {
  updateTemplate((draft) => {
    const item = draft.title_modules[index];
    if (item) Object.assign(item, patch);
  });
}

function setDescModuleField(
  index: number,
  patch: Partial<DescriptionModuleConfig>,
): void {
  updateTemplate((draft) => {
    const item = draft.description_modules[index];
    if (item) Object.assign(item, patch);
  });
}
</script>

<template>
  <div class="builder-wrap">
    <!-- Titel-Baukasten -->
    <div class="builder-section">
      <div class="builder-head">
        <div>
          <h3 class="builder-title">Titel-Baukasten</h3>
          <p class="field-hint">
            Aktive Bausteine werden automatisch verknüpft; leere Platzhalter werden übersprungen.
          </p>
        </div>
        <div class="builder-head-controls">
          <label class="sep-label" for="yt-title-sep">Trenner</label>
          <input
            id="yt-title-sep"
            class="sep-input"
            type="text"
            maxlength="12"
            :value="modelValue.title_separator"
            @input="
              updateTemplate((d) => {
                d.title_separator = ($event.target as HTMLInputElement).value;
              })
            "
          />
          <button type="button" class="btn btn-secondary btn-sm" @click="addTitleModule">
            + Baustein
          </button>
        </div>
      </div>

      <div class="token-bar">
        <span class="token-label">Platzhalter:</span>
        <button
          v-for="tok in TITLE_TOKENS"
          :key="tok"
          type="button"
          class="token-chip mono"
          @click="insertTitleToken(tok)"
        >
          {{ tok }}
        </button>
      </div>

      <div class="module-list">
        <div
          v-for="(mod, idx) in modelValue.title_modules"
          :key="mod.id"
          class="module-row"
          :class="{ 'is-disabled': !mod.enabled }"
        >
          <input
            type="checkbox"
            :checked="mod.enabled"
            :aria-label="`${mod.label} aktivieren`"
            @change="setTitleModuleField(idx, { enabled: ($event.target as HTMLInputElement).checked })"
          />
          <input
            type="text"
            class="mod-label-input"
            :value="mod.label"
            maxlength="60"
            placeholder="Name"
            @input="setTitleModuleField(idx, { label: ($event.target as HTMLInputElement).value })"
          />
          <input
            type="text"
            class="mod-val-input mono"
            :value="mod.value"
            maxlength="120"
            placeholder="Text oder {platzhalter}"
            @focus="activeTitleIndex = idx"
            @input="setTitleModuleField(idx, { value: ($event.target as HTMLInputElement).value })"
          />
          <div class="mod-actions">
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              :disabled="idx === 0"
              aria-label="Nach oben"
              @click="updateTemplate((d) => moveItem(d.title_modules, idx, -1))"
            >
              ↑
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              :disabled="idx === modelValue.title_modules.length - 1"
              aria-label="Nach unten"
              @click="updateTemplate((d) => moveItem(d.title_modules, idx, 1))"
            >
              ↓
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label="Baustein entfernen"
              @click="removeTitleModule(idx)"
            >
              ✕
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Beschreibungs-Baukasten -->
    <div class="builder-section">
      <div class="builder-head">
        <div>
          <h3 class="builder-title">Beschreibungs-Baukasten</h3>
          <p class="field-hint">
            Aktive Blöcke werden in dieser Reihenfolge mit Leerzeile zusammengefügt.
          </p>
        </div>
        <button
          v-if="!modelValue.description_modules.some((block) => block.kind === 'timestamps')"
          type="button"
          class="btn btn-secondary btn-sm"
          :disabled="modelValue.description_modules.length >= 20"
          @click="addDescriptionModule(true)"
        >
          + Zeitstempel
        </button>
        <button type="button" class="btn btn-secondary btn-sm" @click="addDescriptionModule()">
          + Block hinzufügen
        </button>
      </div>

      <div class="token-bar">
        <span class="token-label">Platzhalter:</span>
        <button
          v-for="tok in DESC_TOKENS"
          :key="tok"
          type="button"
          class="token-chip mono"
          @click="insertDescToken(tok)"
        >
          {{ tok }}
        </button>
      </div>

      <div class="module-list">
        <div
          v-for="(mod, idx) in modelValue.description_modules"
          :key="mod.id"
          class="desc-module-card"
          :class="{ 'is-disabled': !mod.enabled }"
        >
          <div class="desc-module-head">
            <input
              type="checkbox"
              :checked="mod.enabled"
              :aria-label="`${mod.label} aktivieren`"
              @change="
                setDescModuleField(idx, { enabled: ($event.target as HTMLInputElement).checked })
              "
            />
            <input
              type="text"
              class="mod-label-input"
              :value="mod.label"
              :aria-label="`Name des Beschreibungsblocks ${idx + 1}`"
              maxlength="60"
              @input="
                setDescModuleField(idx, { label: ($event.target as HTMLInputElement).value })
              "
            />
            <span class="badge tone-neutral">{{ KIND_LABELS[mod.kind] ?? mod.kind }}</span>
            <div class="mod-actions">
              <button
                type="button"
                class="btn btn-ghost btn-xs"
                :disabled="idx === 0"
                aria-label="Nach oben"
                @click="updateTemplate((d) => moveItem(d.description_modules, idx, -1))"
              >
                ↑
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs"
                :disabled="idx === modelValue.description_modules.length - 1"
                aria-label="Nach unten"
                @click="updateTemplate((d) => moveItem(d.description_modules, idx, 1))"
              >
                ↓
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-xs"
                aria-label="Block entfernen"
                @click="removeDescriptionModule(idx)"
              >
                ✕
              </button>
            </div>
          </div>
          <p v-if="mod.kind === 'timestamps'" class="field-hint">
            RELAY ergänzt jeden Streamerwechsel mit der Laufzeit seit Sendebeginn.
            <template v-if="timestampInterval !== null">
              Offene Einträge werden gebündelt veröffentlicht. Die Sperrzeit beträgt {{ timestampInterval }} Sekunden.
            </template>
            <strong v-else-if="mod.enabled">
              Für automatische Zeitstempel oben den Broadcast-Modus und die Updates für Titel und Beschreibung einschalten.
            </strong>
            Die Vorschau zeigt Beispieldaten.
          </p>
          <textarea
            v-else
            rows="2"
            maxlength="2000"
            :value="mod.content"
            placeholder="Textbaustein oder {platzhalter}…"
            @focus="activeDescIndex = idx"
            @input="
              setDescModuleField(idx, { content: ($event.target as HTMLTextAreaElement).value })
            "
          ></textarea>
        </div>
      </div>
    </div>

    <!-- Live-Vorschau -->
    <div class="builder-section preview-box">
      <div class="builder-head">
        <h3 class="builder-title">Live-Vorschau</h3>
        <div class="preview-controls">
          <select v-model="previewStreamerId" aria-label="Test-Streamer für Vorschau">
            <option value="">Demo-Streamer</option>
            <option v-for="s in activeStreamerChoices" :key="s.id" :value="s.id">
              {{ s.name }} (@{{ s.tiktok }})
            </option>
          </select>
          <input
            v-model="previewTiktokTitle"
            type="text"
            placeholder="Beispiel TikTok-Titel"
            aria-label="Beispiel TikTok-Titel"
          />
        </div>
      </div>

      <div v-if="previewError" class="alert alert-error small">{{ previewError }}</div>
      <div v-else-if="preview" class="preview-output">
        <div class="preview-item">
          <div class="preview-meta">
            <span>YouTube-Titel</span>
            <span class="mono">{{ preview.title_length }} / 100</span>
          </div>
          <div class="preview-title">{{ preview.title }}</div>
        </div>
        <div class="preview-item">
          <div class="preview-meta">
            <span>YouTube-Beschreibung</span>
            <span class="mono">{{ preview.description_length }} / 5000</span>
          </div>
          <pre class="preview-desc">{{ preview.description || '– (leer) –' }}</pre>
        </div>
        <div class="preview-item">
          <div class="preview-meta">
            <span>AUTOLIVE Thumbnail-Slate (1280 × 720)</span>
            <span class="mono">{{ slatePreviewLoading ? 'Rendert…' : slatePreviewUrl ? 'PNG' : 'Nicht verfügbar' }}</span>
          </div>
          <img
            v-if="slatePreviewUrl"
            :src="slatePreviewUrl"
            alt="AUTOLIVE Thumbnail Slate Vorschau"
            class="slate-preview-img"
          />
        </div>
      </div>
      <p v-else-if="previewLoading" class="muted small">Vorschau wird berechnet…</p>
    </div>

    <div class="builder-footer">
      <button type="button" class="btn btn-ghost btn-sm" @click="resetDefaults">
        Standard-Module wiederherstellen
      </button>
      <button
        type="button"
        class="btn btn-primary btn-sm"
        :disabled="saving"
        @click="emit('save')"
      >
        <span v-if="saving" class="spinner" aria-hidden="true"></span>
        Titel &amp; Beschreibung speichern
      </button>
    </div>
  </div>
</template>

<style scoped>
.builder-wrap {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.builder-section {
  border-top: 1px solid var(--border);
  padding-top: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.builder-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.builder-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.builder-head-controls,
.preview-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.sep-label {
  font-size: 12px;
  color: var(--text-muted);
}
.sep-input {
  width: 68px;
  text-align: center;
}
.token-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.token-label {
  font-size: 11px;
  color: var(--text-muted);
}
.token-chip {
  font-size: 11px;
  padding: 2px 7px;
  border-radius: var(--radius-pill, 3px);
  border: 1px solid var(--border);
  background: var(--surface-3);
  color: var(--text);
  cursor: pointer;
}
.token-chip:hover {
  border-color: var(--accent);
}
.module-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.module-row {
  display: grid;
  grid-template-columns: auto 150px 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-card, 3px);
}
.desc-module-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-card, 3px);
}
.desc-module-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.mod-label-input {
  min-width: 120px;
}
.mod-actions {
  display: flex;
  gap: 4px;
  margin-left: auto;
}
.is-disabled {
  opacity: 0.55;
}
.preview-box {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-card, 3px);
  padding: 12px;
}
.slate-preview-img {
  display: block;
  width: 100%;
  max-width: 480px;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  border-radius: var(--radius-card, 3px);
  border: 1px solid var(--border);
  background: #070b14;
}
.preview-output {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.preview-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.preview-meta {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-muted);
}
.preview-title {
  font-weight: 600;
  font-size: 14px;
}
.preview-desc {
  margin: 0;
  white-space: pre-wrap;
  font-family: inherit;
  font-size: 12.5px;
  color: var(--text-muted);
  background: var(--surface-1);
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  padding: 8px 10px;
}
.builder-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
@media (max-width: 720px) {
  .builder-wrap :is(button, input, textarea) {
    scroll-margin-block: 100px 180px;
  }
  .module-row {
    grid-template-columns: auto minmax(0, 1fr) auto;
  }
  .mod-label-input {
    min-width: 0;
    max-width: 100%;
  }
  .preview-desc {
    overflow-wrap: anywhere;
  }
  .mod-val-input {
    grid-column: 1 / -1;
  }
}
</style>
