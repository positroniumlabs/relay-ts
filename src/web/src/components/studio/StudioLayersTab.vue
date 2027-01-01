<script setup lang="ts">
import { computed, ref } from 'vue';
import ColorInput from '@/src/components/ColorInput.vue';
import StudioGroup from '@/src/components/StudioGroup.vue';
import ToggleField from '@/src/components/ToggleField.vue';
import { useToast } from '@/src/composables/useToast';
import type {
  OrionStatsMetricKey,
  OverlayLayer,
  OverlayLayerKind,
  OverlayLayerStats,
} from '@/src/api/types';
import type { Section } from '@/src/overlay-studio';
import StudioLayerMediaPanel from './StudioLayerMediaPanel.vue';
import StudioPipSourceControl from './StudioPipSourceControl.vue';
import {
  CARD_STARTER_TEMPLATES,
  CARD_THEME_PRESETS,
  KIND_LABELS,
  LAYER_TEMPLATES,
  VARIABLE_CATEGORIES,
  VARIABLES,
  VISIBILITY_GROUPS,
  type VariableCategory,
} from './layer-catalog';
import type { OverlayLayerStyle } from '@/src/api/types';
const props = defineProps<{
  layers: OverlayLayer[];
  selectedId: string | null;
  selectedIds: string[];
  layerStats: OverlayLayerStats | null;
  chatTest?: { username: string; text: string };
  sounds?: { id: string; name: string }[];
  sendingTest?: boolean;
  sendingGiftTest?: boolean;
  panelId: string;
  tabId: string;
  groupOpen: (section: Section, name: string, fallbackIdx: number) => boolean;
}>();

const emit = defineEmits<{
  (e: 'setGroupOpen', section: Section, name: string, open: boolean): void;
  (e: 'addKind', kind: OverlayLayerKind): void;
  (e: 'addTemplate', template: Omit<OverlayLayer, 'id' | 'z_index'>): void;
  (e: 'alignSelected', edge: 'left' | 'center_x' | 'right' | 'top' | 'center_y' | 'bottom'): void;
  (e: 'exportPack'): void;
  (e: 'importPack', file: File): void;
  (e: 'sendTestChat'): void;
  (e: 'sendTestGiftAlert'): void;
}>();

const { pushToast } = useToast();

const packInput = ref<HTMLInputElement | null>(null);

const selectedLayer = computed(
  () => props.layers.find((layer) => layer.id === props.selectedId) ?? null,
);

function setVideoCrop(side: 'top' | 'right' | 'bottom' | 'left', raw: number): void {
  const layer = selectedLayer.value;
  if (!layer) return;
  const val = Math.min(45, Math.max(0, Number.isFinite(raw) ? raw : 0));
  layer.video_crop = {
    top: layer.video_crop?.top ?? 0,
    right: layer.video_crop?.right ?? 0,
    bottom: layer.video_crop?.bottom ?? 0,
    left: layer.video_crop?.left ?? 0,
    [side]: val,
  };
}

function applyVideoBoxPreset(preset: 'full' | 'center80' | 'pip_br' | 'pip_bl'): void {
  const layer = selectedLayer.value;
  if (!layer) return;
  if (preset === 'full') {
    layer.x = 0;
    layer.y = 0;
    layer.width = 100;
    layer.height = 100;
    layer.video_fit = 'contain';
  } else if (preset === 'center80') {
    layer.x = 10;
    layer.y = 10;
    layer.width = 80;
    layer.height = 80;
    layer.video_fit = 'contain';
  } else if (preset === 'pip_br') {
    layer.x = 70;
    layer.y = 66;
    layer.width = 26;
    layer.height = 28;
    layer.video_fit = 'cover';
  } else {
    layer.x = 4;
    layer.y = 66;
    layer.width = 26;
    layer.height = 28;
    layer.video_fit = 'cover';
  }
}

const activeThemeId = ref<string | null>(null);

function applyThemeStyleToLayer(
  layer: OverlayLayer,
  stylePatch: Partial<OverlayLayerStyle>,
): void {
  if (layer.kind === 'video_frame' || layer.kind === 'video') {
    const {
      bg_color: _bg,
      bg_gradient_end: _bgEnd,
      border_width: _bw,
      ...frameSafePatch
    } = stylePatch;
    Object.assign(layer.style, frameSafePatch, {
      bg_color: 'rgba(0,0,0,0)',
      bg_gradient_end: '',
    });
    return;
  }
  if (layer.kind === 'media') {
    const { bg_color: _bg, bg_gradient_end: _bgEnd, ...mediaSafePatch } = stylePatch;
    Object.assign(layer.style, mediaSafePatch, {
      bg_color: 'rgba(0,0,0,0)',
      bg_gradient_end: '',
    });
    return;
  }
  Object.assign(layer.style, stylePatch);
}

function applyCardTheme(themeId: string, stylePatch: Partial<OverlayLayerStyle>): void {
  if (!selectedLayer.value) return;
  activeThemeId.value = themeId;
  applyThemeStyleToLayer(selectedLayer.value, stylePatch);
}

function applyThemeToAllLayers(): void {
  if (!activeThemeId.value) return;
  const theme = CARD_THEME_PRESETS.find((item) => item.id === activeThemeId.value);
  if (!theme) return;
  let updated = 0;
  for (const layer of props.layers) {
    if (layer.kind === 'media') continue;
    applyThemeStyleToLayer(layer, theme.style);
    updated += 1;
  }
  if (updated > 0) {
    pushToast(`Theme „${theme.label}“ auf ${updated} Ebene(n) angewendet.`, 'success');
  } else {
    pushToast('Keine passenden Ebenen zum Umfärben vorhanden.', 'info');
  }
}

const varCategory = ref<VariableCategory | 'all'>('all');
const varQuery = ref('');
const activeTextTarget = ref<'text' | 'subtext'>('text');

const filteredVariables = computed(() => {
  const q = varQuery.value.trim().toLowerCase();
  return VARIABLES.filter((item) => {
    if (varCategory.value !== 'all' && item.category !== varCategory.value) return false;
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.token.toLowerCase().includes(q) ||
      item.hint.toLowerCase().includes(q)
    );
  });
});

function insertToken(token: string): void {
  if (!selectedLayer.value) return;
  if (activeTextTarget.value === 'subtext') {
    const current = selectedLayer.value.subtext;
    selectedLayer.value.subtext = current ? `${current} ${token}` : token;
    return;
  }
  const current = selectedLayer.value.text;
  selectedLayer.value.text = current ? `${current} ${token}` : token;
}

function onPackFile(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) emit('importPack', file);
}

const ORION_METRIC_OPTIONS: { key: OrionStatsMetricKey; label: string }[] = [
  { key: 'latest_viewers', label: 'Zuschauer' },
  { key: 'peak_viewers', label: 'Spitze' },
  { key: 'like_delta', label: 'Likes' },
  { key: 'chats', label: 'Nachrichten' },
  { key: 'gifts', label: 'Gift-Events' },
  { key: 'gift_diamond_delta', label: 'Diamanten' },
];

const DEFAULT_ORION_METRICS: OrionStatsMetricKey[] = ORION_METRIC_OPTIONS.map((m) => m.key);

const activeOrionMetrics = computed<OrionStatsMetricKey[]>(() => {
  const raw = selectedLayer.value?.orion_metrics;
  if (!raw || raw.length === 0) return [...DEFAULT_ORION_METRICS];
  const seen = new Set<OrionStatsMetricKey>();
  const out: OrionStatsMetricKey[] = [];
  for (const key of raw) {
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out.length > 0 ? out : [...DEFAULT_ORION_METRICS];
});

const orderedOrionMetricRows = computed(() => {
  const active = activeOrionMetrics.value;
  const inactive = DEFAULT_ORION_METRICS.filter((key) => !active.includes(key));
  return [...active, ...inactive].map((key) => ({
    key,
    label: ORION_METRIC_OPTIONS.find((item) => item.key === key)?.label ?? key,
    active: active.includes(key),
    activeIndex: active.indexOf(key),
  }));
});

function setOrionMetrics(next: OrionStatsMetricKey[]): void {
  if (!selectedLayer.value || next.length === 0) return;
  selectedLayer.value.orion_metrics = [...next];
}

function toggleOrionMetric(key: OrionStatsMetricKey): void {
  const current = activeOrionMetrics.value;
  if (current.includes(key)) {
    if (current.length <= 1) return;
    setOrionMetrics(current.filter((item) => item !== key));
  } else {
    setOrionMetrics([...current, key]);
  }
}

function moveOrionMetric(key: OrionStatsMetricKey, delta: -1 | 1): void {
  const current = [...activeOrionMetrics.value];
  const idx = current.indexOf(key);
  const nextIdx = idx + delta;
  if (idx < 0 || nextIdx < 0 || nextIdx >= current.length) return;
  const [item] = current.splice(idx, 1);
  if (!item) return;
  current.splice(nextIdx, 0, item);
  setOrionMetrics(current);
}

function applyOrionPreset(preset: 'all' | 'compact' | 'gifts' | 'bar' | 'sidebar'): void {
  const layer = selectedLayer.value;
  if (!layer) return;
  if (preset === 'all') {
    layer.orion_metrics = [...DEFAULT_ORION_METRICS];
  } else if (preset === 'compact') {
    layer.orion_metrics = ['latest_viewers', 'like_delta', 'gift_diamond_delta'];
  } else if (preset === 'gifts') {
    layer.orion_metrics = ['gift_diamond_delta', 'gifts', 'latest_viewers', 'peak_viewers'];
  } else if (preset === 'bar') {
    layer.orion_layout = 'row';
    layer.orion_show_header = false;
    layer.orion_compact_numbers = true;
    layer.orion_show_dividers = true;
    layer.width = 56;
    layer.height = 8;
  } else if (preset === 'sidebar') {
    layer.orion_layout = 'list';
    layer.orion_show_header = true;
    layer.orion_show_handle = false;
    layer.orion_show_dividers = true;
    layer.width = 22;
    layer.height = 38;
  }
}
</script>

<template>
  <div
    :id="panelId"
    role="tabpanel"
    :aria-labelledby="tabId"
    tabindex="0"
    class="studio-body"
  >
    <input
      ref="packInput"
      class="sr-only"
      type="file"
      accept="application/json,.json"
      @change="onPackFile"
    />

    <div class="layers-pro-presets">
      <span class="muted small">Karten (ohne Variablen):</span>
      <button
        v-for="tpl in CARD_STARTER_TEMPLATES"
        :key="tpl.id"
        type="button"
        class="chip"
        :title="tpl.description"
        @click="$emit('addTemplate', tpl.build())"
      >
        + {{ tpl.label }}
      </button>
    </div>

    <div class="layers-pro-presets">
      <span class="muted small">Widget-Vorlagen:</span>
      <button
        v-for="tpl in LAYER_TEMPLATES"
        :key="tpl.id"
        type="button"
        class="chip"
        :title="tpl.description"
        @click="$emit('addTemplate', tpl.build())"
      >
        + {{ tpl.label }}
      </button>
      <div class="layers-pro-pack">
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('exportPack')">
          Pack-Export
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="packInput?.click()">
          Pack-Import
        </button>
      </div>
    </div>

    <div v-if="layers.length === 0" class="layers-pro-empty">
      <p class="muted">
        Noch keine Pro-Ebene ausgewählt oder angelegt. Wähle oben eine Starter-Vorlage oder lege
        in der Ebenen-Übersicht eine neue Ebene an.
      </p>
    </div>

    <div v-if="selectedIds.length > 0 || selectedLayer" class="layers-align-bar">
      <span class="muted small">
        Ausrichten{{ selectedIds.length > 1 ? ` (${selectedIds.length} Ebenen)` : '' }}:
      </span>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'left')">Links</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'center_x')">Mitte X</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'right')">Rechts</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'top')">Oben</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'center_y')">Mitte Y</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'bottom')">Unten</button>
    </div>

    <template v-if="selectedLayer">
      <StudioGroup
        title="Ebene & Inhalt"
        :open="groupOpen('layers', 'content', 0)"
        @update:open="$emit('setGroupOpen', 'layers', 'content', $event)"
      >
        <div class="studio-grid">
          <div class="field">
            <label for="layer-name">Ebenen-Name</label>
            <input id="layer-name" v-model="selectedLayer.name" type="text" maxlength="80" />
          </div>
          <div class="field">
            <label for="layer-kind">Typ</label>
            <select id="layer-kind" v-model="selectedLayer.kind">
              <option v-for="(label, value) in KIND_LABELS" :key="value" :value="value">
                {{ label }}
              </option>
            </select>
          </div>
          <div class="field">
            <label for="layer-visible-when">Sichtbarkeit (Bedingung)</label>
            <select id="layer-visible-when" v-model="selectedLayer.visible_when">
              <optgroup v-for="grp in VISIBILITY_GROUPS" :key="grp.label" :label="grp.label">
                <option v-for="opt in grp.options" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </optgroup>
            </select>
          </div>
          <div class="field">
            <label for="layer-id-ro">ID (für Automationen/API)</label>
            <input id="layer-id-ro" :value="selectedLayer.id" type="text" readonly class="mono" />
          </div>
        </div>

        <p v-if="selectedLayer.kind === 'orion_stats'" class="field-hint">
          Nur sichtbar, wenn Orion den laufenden Stream erfasst. Die Werte der aktuellen
          Session werden alle 15 Sekunden abgerufen. Geschenk-Events zählen Meldungen,
          auch wenn eine Meldung mehrere Geschenke enthält. Für die Vorschau ohne
          Live-Daten kannst du Beispieldaten einschalten.
        </p>
        <ToggleField v-model="selectedLayer.enabled" label="Ebene aktiviert" />
        <ToggleField
          v-model="selectedLayer.locked"
          label="Position auf Vorschau sperren"
        />

        <div
          v-if="
            selectedLayer.kind !== 'video' &&
            selectedLayer.kind !== 'earnings_hud' &&
            selectedLayer.kind !== 'music_hud' &&
            selectedLayer.kind !== 'queue_hud' &&
            selectedLayer.kind !== 'chat'
          "
          class="field"
        >
          <label for="layer-text">
            {{
              selectedLayer.kind === 'ticker'
                ? 'Ticker-Texte (eine Zeile = ein Eintrag)'
                : selectedLayer.kind === 'video_frame'
                  ? 'Rahmen-Badge oben (optional, leer = nur Rahmen)'
                  : selectedLayer.kind === 'media'
                    ? 'Bildunterschrift (optional, leer = nur Bild)'
                    : selectedLayer.kind === 'status_hud'
                      ? 'Eigenes Label (optional, leer = Live-Status-Pill)'
                      : selectedLayer.kind === 'autolive_hud'
                        ? 'Eigenes Label (optional, leer = AUTOLIVE · Modus)'
                        : selectedLayer.kind === 'shutdown_countdown'
                          ? 'Eigenes Label (optional, leer = Countdown-Label)'
                          : selectedLayer.kind === 'orion_stats'
                            ? 'Kopfzeilen-Titel (optional, leer = ORION)'
                            : selectedLayer.kind === 'gift_alerts'
                        ? 'Nachrichten-Vorlage (leer = Standard)'
                        : selectedLayer.kind === 'chatbot'
                          ? 'Kopfzeile des Chatbot-Fensters (leer = CHATBOT · LIVE)'
                          : selectedLayer.kind === 'chatbot_leaderboard'
                            ? 'Überschrift (leer = TOP 10 RANGLISTE)'
                            : 'Haupttext / Label'
            }}
          </label>
          <textarea
            id="layer-text"
            v-model="selectedLayer.text"
            :rows="selectedLayer.kind === 'ticker' ? 5 : 2"
            maxlength="4000"
            style="resize: vertical"
            @focus="activeTextTarget = 'text'"
          ></textarea>
          <p v-if="selectedLayer.kind === 'ticker'" class="field-hint">
            Mehrere Zeilen laufen automatisch nacheinander mit Trennzeichen durch (bis 4.000 Zeichen).
          </p>
          <p v-else-if="selectedLayer.kind === 'autolive_hud'" class="field-hint">
            Farben passen sich automatisch an den aktiven Modus an (IDLE grün, TAKEOVER amber, ASSIST blau). Im Untertext kannst du z. B. <code>&#123;&#123;streamer&#125;&#125;</code> anzeigen lassen.
          </p>
          <p v-else-if="selectedLayer.kind === 'shutdown_countdown'" class="field-hint">
            Zeigt die Restzeit des Stream-Ende-Countdowns aus dem Cockpit (in den letzten 60 s automatisch rot). Sichtbarkeit standardmäßig nur bei aktivem Countdown.
          </p>
          <p v-else-if="selectedLayer.kind === 'chatbot'" class="field-hint">
            Bei „Overlay“ und „Overlay + Chat“ bleibt das Fenster sichtbar und wartet zwischen Antworten auf Chatbefehle. Position und Sichtbarkeit gelten auch für Testnachrichten.
          </p>
          <p v-else-if="selectedLayer.kind === 'chatbot_longbets'" class="field-hint">
            Zeigt bis zu drei Wetten pro Seite im Wechsel. Ohne laufende Wetten bleibt die Karte unsichtbar.
          </p>
          <p v-else-if="selectedLayer.kind === 'chatbot_leaderboard'" class="field-hint">
            Zeigt die aktuellen Top-Punkte aus der Chatbot-Datenbank kompakt an und aktualisiert sich bei jeder Punkteänderung automatisch im laufenden Stream.
          </p>
          <div class="layers-var-picker">
            <div class="layers-var-toolbar">
              <div class="layers-var-cats" role="tablist" aria-label="Variablen-Kategorien">
                <button
                  v-for="cat in VARIABLE_CATEGORIES"
                  :key="cat.id"
                  type="button"
                  class="chip"
                  :class="{ 'is-active': varCategory === cat.id }"
                  @click="varCategory = cat.id"
                >
                  {{ cat.label }}
                </button>
              </div>
              <input
                v-model="varQuery"
                type="search"
                class="layers-var-search"
                placeholder="Variable suchen…"
                aria-label="Variablen filtern"
              />
            </div>
            <div class="layers-token-bar">
              <button
                v-for="v in filteredVariables"
                :key="v.token"
                type="button"
                class="chip"
                :title="`${v.token} · ${v.hint} (Bsp: ${v.sample})`"
                @click="insertToken(v.token)"
              >
                {{ v.label }}
              </button>
              <span v-if="filteredVariables.length === 0" class="muted small">
                Keine passenden Variablen gefunden.
              </span>
            </div>
            <p class="field-hint">
              Klick fügt in <strong>{{ activeTextTarget === 'subtext' ? 'Untertext' : 'Haupttext' }}</strong> ein (Hover zeigt Token &amp; Beispiel).
            </p>
          </div>
        </div>

        <div
          v-if="
            selectedLayer.kind !== 'video' &&
            selectedLayer.kind !== 'status_hud' &&
            selectedLayer.kind !== 'earnings_hud' &&
            selectedLayer.kind !== 'orion_stats' &&
            selectedLayer.kind !== 'music_hud' &&
            selectedLayer.kind !== 'queue_hud' &&
            selectedLayer.kind !== 'chat' &&
            selectedLayer.kind !== 'gift_alerts'
          "
          class="field"
        >
          <label for="layer-subtext">
            <template v-if="selectedLayer.kind === 'autolive_hud'">
              Untertext / Zusatzinfo (z. B. <code>&#123;&#123;streamer&#125;&#125;</code>)
            </template>
            <template v-else-if="selectedLayer.kind === 'chatbot_leaderboard' || selectedLayer.kind === 'chatbot_longbets'">
              Währungs-Label (optional, leer = Chatbot-Währung)
            </template>
            <template v-else>Untertext (optional)</template>
          </label>
          <input
            id="layer-subtext"
            v-model="selectedLayer.subtext"
            type="text"
            maxlength="500"
            :placeholder="selectedLayer.kind === 'autolive_hud' ? 'z. B. {{streamer}}' : undefined"
            @focus="activeTextTarget = 'subtext'"
          />
        </div>
      </StudioGroup>

      <StudioGroup
        v-if="
          selectedLayer.kind === 'video' ||
          selectedLayer.kind === 'media' ||
          selectedLayer.kind === 'progress_bar' ||
          selectedLayer.kind === 'ticker' ||
          selectedLayer.kind === 'countdown' ||
          selectedLayer.kind === 'video_frame' ||
          selectedLayer.kind === 'earnings_hud' ||
          selectedLayer.kind === 'orion_stats' ||
          selectedLayer.kind === 'match_hud' ||
          selectedLayer.kind === 'queue_hud' ||
          selectedLayer.kind === 'chatbot_leaderboard' ||
          selectedLayer.kind === 'chat' ||
          selectedLayer.kind === 'gift_alerts'
        "
        title="Widget-Einstellungen"
        :open="groupOpen('layers', 'widget', 1)"
        @update:open="$emit('setGroupOpen', 'layers', 'widget', $event)"
      >
        <div v-if="selectedLayer.kind === 'video'" class="studio-grid">
          <div class="field">
            <label for="layer-video-source">Video-Quelle</label>
            <select id="layer-video-source" v-model="selectedLayer.video_source">
              <option value="primary">Hauptquelle (TikTok / Datei / Screen)</option>
              <option value="pip">PiP-Quelle (Slot 2 · Live oder Video)</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-video-fit">Skalierung / Einpassung</label>
            <select id="layer-video-fit" v-model="selectedLayer.video_fit">
              <option value="contain">Contain (vollständig einpassen)</option>
              <option value="cover">Cover (Rahmen ausfüllen)</option>
              <option value="fill">Strecken (Fill)</option>
            </select>
          </div>
          <StudioPipSourceControl
            :active-video-source="selectedLayer.video_source === 'pip' ? 'pip' : 'primary'"
          />
          <div class="field" style="grid-column: 1 / -1">
            <ToggleField
              :model-value="selectedLayer.video_aspect_lock !== false"
              label="Seitenverhältnis bei Einpassung beibehalten"
              @update:model-value="selectedLayer.video_aspect_lock = $event"
            />
          </div>
          <div class="field" style="grid-column: 1 / -1">
            <span class="small muted" style="display: block; margin-bottom: 6px">Schnell-Presets:</span>
            <div style="display: flex; flex-wrap: wrap; gap: 6px">
              <button type="button" class="chip" @click="applyVideoBoxPreset('full')">Vollbild (100%)</button>
              <button type="button" class="chip" @click="applyVideoBoxPreset('center80')">Zentriert (80%)</button>
              <button type="button" class="chip" @click="applyVideoBoxPreset('pip_br')">PiP unten rechts</button>
              <button type="button" class="chip" @click="applyVideoBoxPreset('pip_bl')">PiP unten links</button>
            </div>
          </div>
          <div class="field">
            <label for="layer-crop-top">Zuschnitt Oben (%)</label>
            <input
              id="layer-crop-top"
              type="number"
              min="0"
              max="45"
              step="1"
              :value="selectedLayer.video_crop?.top ?? 0"
              @input="setVideoCrop('top', Number(($event.target as HTMLInputElement).value))"
            />
          </div>
          <div class="field">
            <label for="layer-crop-right">Zuschnitt Rechts (%)</label>
            <input
              id="layer-crop-right"
              type="number"
              min="0"
              max="45"
              step="1"
              :value="selectedLayer.video_crop?.right ?? 0"
              @input="setVideoCrop('right', Number(($event.target as HTMLInputElement).value))"
            />
          </div>
          <div class="field">
            <label for="layer-crop-bottom">Zuschnitt Unten (%)</label>
            <input
              id="layer-crop-bottom"
              type="number"
              min="0"
              max="45"
              step="1"
              :value="selectedLayer.video_crop?.bottom ?? 0"
              @input="setVideoCrop('bottom', Number(($event.target as HTMLInputElement).value))"
            />
          </div>
          <div class="field">
            <label for="layer-crop-left">Zuschnitt Links (%)</label>
            <input
              id="layer-crop-left"
              type="number"
              min="0"
              max="45"
              step="1"
              :value="selectedLayer.video_crop?.left ?? 0"
              @input="setVideoCrop('left', Number(($event.target as HTMLInputElement).value))"
            />
          </div>
          <p class="field-hint" style="grid-column: 1 / -1">
            Ebenen mit kleinerem Z-Index als diese Video-Ebene liegen automatisch <strong>hinter</strong> dem Video (Underlay); Ebenen mit größerem oder gleichem Z-Index liegen davor (Overlay). Änderungen erfolgen ohne RTMP-Neustart.
          </p>
        </div>

        <StudioLayerMediaPanel
          v-else-if="selectedLayer.kind === 'media'"
          :layer="selectedLayer"
        />

        <div v-else-if="selectedLayer.kind === 'progress_bar'" class="studio-grid">
          <div class="field">
            <label for="layer-goal-source">Datenquelle</label>
            <select id="layer-goal-source" v-model="selectedLayer.goal_source">
              <option value="coins">Live Coins (Zeitraum)</option>
              <option value="net">Netto-Umsatz (EUR/USD)</option>
              <option value="session_coins">Session Coins (aktueller Stream)</option>
              <option value="gifts">Live-Geschenke</option>
              <option value="viewers">Live Zuschauer</option>
              <option value="peak_viewers">Zuschauer-Peak (Session)</option>
              <option value="followers">Follower-Stand</option>
              <option value="chat_messages">Chat-Nachrichten (Session)</option>
              <option value="unique_chatters">Aktive Chatter (30 Min)</option>
              <option value="manual">Manueller Zähler</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-goal-target">Zielwert</label>
            <input id="layer-goal-target" v-model.number="selectedLayer.goal_target" type="number" min="1" />
          </div>
          <div v-if="selectedLayer.goal_source === 'manual'" class="field">
            <label for="layer-goal-val">Aktueller Stand</label>
            <input id="layer-goal-val" v-model.number="selectedLayer.goal_value" type="number" min="0" />
          </div>
          <div class="field">
            <label for="layer-goal-unit">Einheit</label>
            <input id="layer-goal-unit" v-model="selectedLayer.goal_unit" type="text" maxlength="32" />
          </div>
          <ToggleField v-model="selectedLayer.show_percent" label="Prozent anzeigen" />
        </div>

        <div v-else-if="selectedLayer.kind === 'ticker'" class="studio-grid">
          <div class="field">
            <label for="layer-ticker-speed">Geschwindigkeit (px/s)</label>
            <input id="layer-ticker-speed" v-model.number="selectedLayer.speed" type="number" min="10" max="800" />
          </div>
          <div class="field">
            <label for="layer-ticker-sep">Trennzeichen</label>
            <input id="layer-ticker-sep" v-model="selectedLayer.separator" type="text" maxlength="40" />
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'countdown'" class="studio-grid">
          <div class="field">
            <label for="layer-cd-mode">Timer-Modus</label>
            <select id="layer-cd-mode" v-model="selectedLayer.countdown_mode">
              <option value="duration">Countdown (Sekunden)</option>
              <option value="until">Bis Uhrzeit (HH:MM)</option>
              <option value="session_uptime">Stream-Laufzeit</option>
            </select>
          </div>
          <div v-if="selectedLayer.countdown_mode === 'duration'" class="field">
            <label for="layer-cd-sec">Dauer (Sekunden)</label>
            <input id="layer-cd-sec" v-model.number="selectedLayer.countdown_seconds" type="number" min="0" max="86400" />
          </div>
          <div v-if="selectedLayer.countdown_mode === 'until'" class="field">
            <label for="layer-cd-until">Zielzeit (HH:MM oder ISO)</label>
            <input id="layer-cd-until" v-model="selectedLayer.countdown_until" type="text" placeholder="22:00" />
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'video_frame'" class="studio-grid">
          <div class="field">
            <label for="layer-frame-style">Rahmen-Stil</label>
            <select id="layer-frame-style" v-model="selectedLayer.frame_style">
              <option value="solid">Durchgehender Rahmen</option>
              <option value="gradient">Farbverlauf (Border → Akzent)</option>
              <option value="corners">Kamera-Ecken (HUD)</option>
              <option value="double">Doppelrahmen (Border + Akzent)</option>
              <option value="neon_pulse">Neon-Röhre (Glow + Kern)</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-frame-padding">Abstand zum Bildrand (px)</label>
            <input
              id="layer-frame-padding"
              v-model.number="selectedLayer.frame_padding"
              type="number"
              min="-40"
              max="80"
            />
          </div>
          <div class="field">
            <ToggleField
              :model-value="selectedLayer.frame_follow_video !== false"
              label="Gesamtbildrand automatisch umrahmen"
              @update:model-value="selectedLayer.frame_follow_video = $event"
            />
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'match_hud'" class="studio-grid">
          <div class="field">
            <label for="layer-match-source">Match-Datenquelle</label>
            <select id="layer-match-source" v-model="selectedLayer.match_source_mode">
              <option value="auto">Auto (Webcast bevorzugt)</option>
              <option value="external">Externe Einnahmenquelle</option>
              <option value="webcast">Nur TikTok Live-Room Webcast</option>
            </select>
          </div>
          <div class="field" style="grid-column: 1 / -1">
            <p class="field-hint">
              Zeigt aktives PK-Battle mit Punktestand, Split-Balken und Restzeit. Bei deaktivierter Ebene entstehen 0 % Overhead.
            </p>
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'orion_stats'" class="studio-grid">
          <div class="field">
            <label for="layer-orion-layout">Layout</label>
            <select
              id="layer-orion-layout"
              :value="selectedLayer.orion_layout ?? 'grid'"
              @change="selectedLayer.orion_layout = ($event.target as HTMLSelectElement).value as OverlayLayer['orion_layout']"
            >
              <option value="grid">Kachel-Raster</option>
              <option value="row">Kompakt-Leiste (horizontal)</option>
              <option value="list">Vertikale Liste</option>
            </select>
          </div>
          <div v-if="(selectedLayer.orion_layout ?? 'grid') === 'grid'" class="field">
            <label for="layer-orion-columns">Spalten</label>
            <select
              id="layer-orion-columns"
              :value="selectedLayer.orion_columns ?? 0"
              @change="selectedLayer.orion_columns = Number(($event.target as HTMLSelectElement).value)"
            >
              <option :value="0">Automatisch</option>
              <option :value="1">1 Spalte</option>
              <option :value="2">2 Spalten</option>
              <option :value="3">3 Spalten</option>
              <option :value="6">6 Spalten</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-orion-highlight">Hervorgehobene Kennzahl</label>
            <select
              id="layer-orion-highlight"
              :value="selectedLayer.orion_highlight_metric ?? 'first'"
              @change="selectedLayer.orion_highlight_metric = ($event.target as HTMLSelectElement).value as OverlayLayer['orion_highlight_metric']"
            >
              <option value="first">Erste aktive Kennzahl</option>
              <option value="none">Keine Hervorhebung</option>
              <option v-for="m in ORION_METRIC_OPTIONS" :key="m.key" :value="m.key">
                {{ m.label }}
              </option>
            </select>
          </div>
          <div class="field" style="grid-column: 1 / -1">
            <span class="small muted" style="display: block; margin-bottom: 6px">Schnell-Presets:</span>
            <div style="display: flex; flex-wrap: wrap; gap: 6px">
              <button type="button" class="chip" @click="applyOrionPreset('all')">Alle 6 Werte</button>
              <button type="button" class="chip" @click="applyOrionPreset('compact')">Kompakt (3)</button>
              <button type="button" class="chip" @click="applyOrionPreset('gifts')">Gifts &amp; Fokus</button>
              <button type="button" class="chip" @click="applyOrionPreset('bar')">Leiste (oben/unten)</button>
              <button type="button" class="chip" @click="applyOrionPreset('sidebar')">Seitenleiste</button>
            </div>
          </div>
          <div class="field" style="grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 12px">
            <ToggleField
              :model-value="selectedLayer.orion_show_header !== false"
              label="Kopfzeile anzeigen"
              @update:model-value="selectedLayer.orion_show_header = $event"
            />
            <ToggleField
              v-if="selectedLayer.orion_show_header !== false"
              :model-value="selectedLayer.orion_show_handle !== false"
              label="Kanal-Handle (@…)"
              @update:model-value="selectedLayer.orion_show_handle = $event"
            />
            <ToggleField
              v-if="selectedLayer.orion_show_header !== false"
              :model-value="selectedLayer.orion_show_live_badge !== false"
              label="LIVE-Indikator"
              @update:model-value="selectedLayer.orion_show_live_badge = $event"
            />
            <ToggleField
              :model-value="selectedLayer.orion_show_dividers !== false"
              label="Trennlinien"
              @update:model-value="selectedLayer.orion_show_dividers = $event"
            />
            <ToggleField
              :model-value="Boolean(selectedLayer.orion_compact_numbers)"
              label="Kompakte Zahlen (z. B. 46,3k)"
              @update:model-value="selectedLayer.orion_compact_numbers = $event"
            />
          </div>
          <div class="field" style="grid-column: 1 / -1">
            <span class="small muted" style="display: block; margin-bottom: 6px">
              Kennzahlen &amp; Reihenfolge (mind. 1 aktiv):
            </span>
            <div class="orion-metrics-list">
              <div
                v-for="row in orderedOrionMetricRows"
                :key="row.key"
                class="orion-metric-row"
                :class="{ 'is-inactive': !row.active }"
              >
                <label class="orion-metric-toggle">
                  <input
                    type="checkbox"
                    :checked="row.active"
                    :disabled="row.active && activeOrionMetrics.length <= 1"
                    @change="toggleOrionMetric(row.key)"
                  />
                  <span>{{ row.label }}</span>
                </label>
                <div v-if="row.active" class="orion-metric-order">
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    :disabled="row.activeIndex === 0"
                    :aria-label="`${row.label} nach oben`"
                    @click="moveOrionMetric(row.key, -1)"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    :disabled="row.activeIndex === activeOrionMetrics.length - 1"
                    :aria-label="`${row.label} nach unten`"
                    @click="moveOrionMetric(row.key, 1)"
                  >
                    ↓
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'earnings_hud'" class="studio-grid">
          <div class="field" style="grid-column: 1 / -1">
            <ToggleField
              :model-value="Boolean(selectedLayer.show_goal_bar)"
              label="Spendenziel-Balken im Einnahmen-HUD anzeigen"
              @update:model-value="selectedLayer.show_goal_bar = $event"
            />
          </div>
          <template v-if="selectedLayer.show_goal_bar">
            <div class="field">
              <label for="layer-ehud-goal-source">Ziel-Quelle</label>
              <select id="layer-ehud-goal-source" v-model="selectedLayer.goal_source">
                <option value="net">Netto-Umsatz (EUR/USD)</option>
                <option value="coins">Live Coins (Zeitraum)</option>
                <option value="session_coins">Session Coins</option>
                <option value="gifts">Live Gifts</option>
                <option value="viewers">Live Zuschauer</option>
                <option value="manual">Manueller Zähler</option>
              </select>
            </div>
            <div class="field">
              <label for="layer-ehud-goal-target">Zielwert</label>
              <input id="layer-ehud-goal-target" v-model.number="selectedLayer.goal_target" type="number" min="1" />
            </div>
          </template>
        </div>

        <div v-else-if="selectedLayer.kind === 'queue_hud'" class="studio-grid">
          <div class="field">
            <label for="layer-queue-max">Max. Einträge</label>
            <input
              id="layer-queue-max"
              v-model.number="selectedLayer.queue_max_entries"
              type="number"
              min="1"
              max="10"
            />
            <p class="field-hint">
              Laufender Eintrag wird mit <code class="mono">▶</code> in der Akzentfarbe hervorgehoben.
            </p>
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'chatbot_leaderboard'" class="studio-grid">
          <div class="field">
            <label for="layer-leaderboard-max">Anzahl Plätze (1–10)</label>
            <input
              id="layer-leaderboard-max"
              v-model.number="selectedLayer.leaderboard_max_entries"
              type="number"
              min="1"
              max="10"
            />
            <p class="field-hint">
              Kompakte Rangliste der Top-Zuschauer. Aktualisiert sich dynamisch über den Chatbot-Store.
            </p>
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'chat'" class="studio-grid">
          <div class="field">
            <label for="layer-chat-style">Darstellung</label>
            <select id="layer-chat-style" v-model="selectedLayer.chat_style">
              <option value="bubbles">Bubbles (einzelne Sprechblasen)</option>
              <option value="panel">Panel (hinterlegte Box)</option>
              <option value="minimal">Minimal (nur Text)</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-chat-max-lines">Max. Nachrichten</label>
            <input
              id="layer-chat-max-lines"
              v-model.number="selectedLayer.chat_max_lines"
              type="number"
              min="1"
              max="30"
            />
          </div>
          <div class="field" style="grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 12px">
            <ToggleField
              :model-value="Boolean(selectedLayer.chat_show_timestamps)"
              label="Zeitstempel"
              @update:model-value="selectedLayer.chat_show_timestamps = $event"
            />
            <ToggleField
              :model-value="selectedLayer.chat_show_tiers !== false"
              label="Badges / Tiers"
              @update:model-value="selectedLayer.chat_show_tiers = $event"
            />
            <ToggleField
              :model-value="Boolean(selectedLayer.chat_show_stats)"
              label="Chat-Statistik"
              @update:model-value="selectedLayer.chat_show_stats = $event"
            />
            <ToggleField
              :model-value="selectedLayer.chat_name_colors !== false"
              label="Farbige Namen"
              @update:model-value="selectedLayer.chat_name_colors = $event"
            />
          </div>
          <template v-if="chatTest">
            <div class="field">
              <label for="layer-chat-test-user">Test-Nutzername</label>
              <input id="layer-chat-test-user" v-model="chatTest.username" type="text" maxlength="64" />
            </div>
            <div class="field">
              <label for="layer-chat-test-text">Testnachricht</label>
              <div style="display: flex; gap: 6px">
                <input id="layer-chat-test-text" v-model="chatTest.text" type="text" maxlength="300" />
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  :disabled="sendingTest || !chatTest.text.trim()"
                  @click="$emit('sendTestChat')"
                >
                  {{ sendingTest ? 'Sendet…' : 'Test' }}
                </button>
              </div>
            </div>
          </template>
          <p class="field-hint" style="grid-column: 1 / -1">
            Chat-API URL &amp; Key werden global unter <strong>Einstellungen → Chat-Overlay</strong> gepflegt.
          </p>
        </div>

        <div v-else-if="selectedLayer.kind === 'gift_alerts'" class="studio-grid">
          <div class="field">
            <label for="layer-gift-min-coins">Mindest-Coins</label>
            <input
              id="layer-gift-min-coins"
              v-model.number="selectedLayer.gift_min_coins"
              type="number"
              min="1"
              max="1000000"
            />
          </div>
          <div class="field">
            <label for="layer-gift-duration">Anzeigedauer (ms)</label>
            <input
              id="layer-gift-duration"
              v-model.number="selectedLayer.gift_duration_ms"
              type="number"
              min="1000"
              max="30000"
              step="250"
            />
          </div>
          <div class="field">
            <label for="layer-gift-combo">Combo-Fenster (ms)</label>
            <input
              id="layer-gift-combo"
              v-model.number="selectedLayer.gift_combo_window_ms"
              type="number"
              min="0"
              max="15000"
              step="250"
            />
          </div>
          <div class="field">
            <label for="layer-gift-anim">Popup-Animation</label>
            <select id="layer-gift-anim" v-model="selectedLayer.gift_animation">
              <option value="slide_up">Hochgleiten</option>
              <option value="scale">Aufpoppen</option>
              <option value="fade">Einblenden</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-gift-sound">Soundboard-Effekt</label>
            <select id="layer-gift-sound" v-model="selectedLayer.gift_soundboard_sound_id">
              <option value="">Kein Sound</option>
              <option v-for="s in sounds ?? []" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>
          <div class="field" style="display: flex; align-items: flex-end">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="sendingGiftTest"
              @click="$emit('sendTestGiftAlert')"
            >
              {{ sendingGiftTest ? 'Sendet…' : 'Test-Gift-Alert senden' }}
            </button>
          </div>
          <div class="field" style="grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 12px">
            <ToggleField
              :model-value="selectedLayer.gift_show_icon !== false"
              label="Gift-Icon anzeigen"
              @update:model-value="selectedLayer.gift_show_icon = $event"
            />
            <ToggleField
              :model-value="Boolean(selectedLayer.gift_match_all_streamers)"
              label="Alerts aller Streamer anzeigen"
              @update:model-value="selectedLayer.gift_match_all_streamers = $event"
            />
          </div>
          <p class="field-hint" style="grid-column: 1 / -1">
            Vorlagen-Variablen im Haupttext: <code class="mono">&#123;&#123;user&#125;&#125;</code>,
            <code class="mono">&#123;&#123;count&#125;&#125;</code>,
            <code class="mono">&#123;&#123;gift&#125;&#125;</code>,
            <code class="mono">&#123;&#123;coins&#125;&#125;</code>,
            <code class="mono">&#123;&#123;combo&#125;&#125;</code>,
            <code class="mono">&#123;&#123;streamer&#125;&#125;</code>.
          </p>
        </div>
      </StudioGroup>

      <StudioGroup
        title="Geometrie & Design"
        :open="groupOpen('layers', 'design', 2)"
        @update:open="$emit('setGroupOpen', 'layers', 'design', $event)"
      >
        <div class="studio-grid">
          <div class="field" style="grid-column: 1 / -1">
            <span class="small muted" style="display: block; margin-bottom: 6px">Design-Themes (1-Klick):</span>
            <div style="display: flex; flex-wrap: wrap; gap: 6px; align-items: center">
              <button
                v-for="theme in CARD_THEME_PRESETS"
                :key="theme.id"
                type="button"
                class="chip"
                :class="{ 'is-active': activeThemeId === theme.id }"
                @click="applyCardTheme(theme.id, theme.style)"
              >
                {{ theme.label }}
              </button>
              <button
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="!activeThemeId"
                title="Ausgewähltes Theme auf alle Nicht-Medien-Ebenen übertragen"
                @click="applyThemeToAllLayers"
              >
                Auf alle Ebenen anwenden
              </button>
            </div>
          </div>
          <p
            v-if="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            class="field-hint"
            style="grid-column: 1 / -1; margin-top: 0"
          >
            Position &amp; Größe umrahmen automatisch den gesamten Bildrand. Für freie Positionierung oben
            „Gesamtbildrand automatisch umrahmen“ deaktivieren.
          </p>
          <div class="field">
            <label for="layer-x">X (%)</label>
            <input
              id="layer-x"
              v-model.number="selectedLayer.x"
              type="number"
              min="0"
              max="100"
              step="0.5"
              :disabled="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            />
          </div>
          <div class="field">
            <label for="layer-y">Y (%)</label>
            <input
              id="layer-y"
              v-model.number="selectedLayer.y"
              type="number"
              min="0"
              max="100"
              step="0.5"
              :disabled="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            />
          </div>
          <div class="field">
            <label for="layer-w">Breite (%)</label>
            <input
              id="layer-w"
              v-model.number="selectedLayer.width"
              type="number"
              min="2"
              max="100"
              step="0.5"
              :disabled="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            />
          </div>
          <div class="field">
            <label for="layer-h">Höhe (%)</label>
            <input
              id="layer-h"
              v-model.number="selectedLayer.height"
              type="number"
              min="2"
              max="100"
              step="0.5"
              :disabled="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            />
          </div>
          <div class="field">
            <label for="layer-opacity">Deckkraft</label>
            <input id="layer-opacity" v-model.number="selectedLayer.opacity" type="number" min="0" max="1" step="0.05" />
          </div>
          <div class="field">
            <label for="layer-radius">Eckenradius (px)</label>
            <input id="layer-radius" v-model.number="selectedLayer.style.border_radius" type="number" min="0" max="200" />
          </div>
          <div class="field">
            <label for="layer-font-size">Schriftgröße (px)</label>
            <input id="layer-font-size" v-model.number="selectedLayer.style.font_size" type="number" min="8" max="160" />
          </div>
          <div class="field">
            <label for="layer-sub-size">Untertext (px)</label>
            <input id="layer-sub-size" v-model.number="selectedLayer.style.subtext_size" type="number" min="8" max="120" />
          </div>
          <div class="field">
            <label for="layer-align">Horizontal-Ausrichtung</label>
            <select id="layer-align" v-model="selectedLayer.style.align">
              <option value="left">Links</option>
              <option value="center">Zentriert</option>
              <option value="right">Rechts</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-valign">Vertikal-Ausrichtung</label>
            <select id="layer-valign" v-model="selectedLayer.style.vertical_align">
              <option value="top">Oben</option>
              <option value="middle">Mitte</option>
              <option value="bottom">Unten</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-weight">Schriftstärke</label>
            <select id="layer-weight" v-model="selectedLayer.style.font_weight">
              <option value="bold">Fett</option>
              <option value="normal">Normal</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-padding">Innenabstand (px)</label>
            <input id="layer-padding" v-model.number="selectedLayer.style.padding" type="number" min="0" max="80" />
          </div>
          <div class="field">
            <label for="layer-line-gap">Zeilenabstand (px)</label>
            <input id="layer-line-gap" v-model.number="selectedLayer.style.line_gap" type="number" min="0" max="40" />
          </div>
          <div class="field">
            <label for="layer-border-w">Rahmen (px)</label>
            <input id="layer-border-w" v-model.number="selectedLayer.style.border_width" type="number" min="0" max="32" />
          </div>
          <div class="field">
            <label for="layer-bg-color">Hintergrundfarbe</label>
            <ColorInput id="layer-bg-color" v-model="selectedLayer.style.bg_color" alpha />
          </div>
          <div class="field">
            <label for="layer-grad-end">Verlauf-Endfarbe</label>
            <ColorInput id="layer-grad-end" v-model="selectedLayer.style.bg_gradient_end" alpha />
          </div>
          <div class="field">
            <label for="layer-grad-dir">Verlaufs-Richtung</label>
            <select id="layer-grad-dir" v-model="selectedLayer.style.bg_gradient_direction">
              <option value="diagonal">Diagonal</option>
              <option value="horizontal">Horizontal</option>
              <option value="vertical">Vertikal</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-text-color">Textfarbe</label>
            <ColorInput id="layer-text-color" v-model="selectedLayer.style.text_color" alpha />
          </div>
          <div class="field">
            <label for="layer-subtext-color">Untertextfarbe</label>
            <ColorInput id="layer-subtext-color" v-model="selectedLayer.style.subtext_color" alpha />
          </div>
          <div class="field">
            <label for="layer-accent-color">Akzentfarbe</label>
            <ColorInput id="layer-accent-color" v-model="selectedLayer.style.accent_color" alpha />
          </div>
          <div class="field">
            <label for="layer-border-color">Rahmenfarbe</label>
            <ColorInput id="layer-border-color" v-model="selectedLayer.style.border_color" alpha />
          </div>
          <div v-if="selectedLayer.kind === 'orion_stats'" class="field">
            <label for="layer-track-color">Trennlinienfarbe</label>
            <ColorInput id="layer-track-color" v-model="selectedLayer.style.track_color" alpha />
          </div>
          <div class="field">
            <label for="layer-glow-color">Glow-Farbe</label>
            <ColorInput id="layer-glow-color" v-model="selectedLayer.style.glow_color" alpha />
          </div>
          <div class="field">
            <label for="layer-accent-bar">Akzent-Leiste</label>
            <select id="layer-accent-bar" v-model="selectedLayer.style.accent_bar">
              <option value="none">Keine</option>
              <option value="left">Links</option>
              <option value="top">Oben</option>
              <option value="right">Rechts</option>
              <option value="bottom">Unten</option>
            </select>
          </div>
          <div v-if="selectedLayer.style.accent_bar && selectedLayer.style.accent_bar !== 'none'" class="field">
            <label for="layer-accent-bar-w">Leistenbreite (px)</label>
            <input id="layer-accent-bar-w" v-model.number="selectedLayer.style.accent_bar_width" type="number" min="1" max="32" />
          </div>
          <div class="field" style="display: flex; align-items: flex-end">
            <ToggleField
              :model-value="Boolean(selectedLayer.style.text_shadow)"
              label="Text-Schatten"
              @update:model-value="selectedLayer.style.text_shadow = $event"
            />
          </div>
        </div>
      </StudioGroup>

      <StudioGroup
        title="Animation"
        :open="groupOpen('layers', 'animation', 3)"
        @update:open="$emit('setGroupOpen', 'layers', 'animation', $event)"
      >
        <div class="studio-grid">
          <div class="field">
            <label for="layer-enter">Einblend-Effekt</label>
            <select id="layer-enter" v-model="selectedLayer.animation.enter">
              <option value="none">Keiner</option>
              <option value="fade">Einblenden (Fade)</option>
              <option value="slide_left">Von links einschieben</option>
              <option value="slide_right">Von rechts einschieben</option>
              <option value="slide_up">Von unten hochfahren</option>
              <option value="slide_down">Von oben herabfahren</option>
              <option value="scale">Aufzoomen (Scale)</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-enter-ms">Dauer (ms)</label>
            <input id="layer-enter-ms" v-model.number="selectedLayer.animation.enter_ms" type="number" min="0" max="3000" step="50" />
          </div>
          <div class="field">
            <label for="layer-loop">Dauer-Animation</label>
            <select id="layer-loop" v-model="selectedLayer.animation.loop">
              <option value="none">Keine</option>
              <option value="pulse">Sanftes Pulsieren</option>
              <option value="glow">Atmender Glow</option>
            </select>
          </div>
        </div>
      </StudioGroup>
    </template>
  </div>
</template>

<style scoped>
.layers-pro-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
}

.layers-pro-add,
.layers-pro-pack,
.layers-pro-presets,
.layers-token-bar,
.layers-align-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.layers-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
}

.layers-stack-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--surface-2, var(--bg));
  cursor: pointer;
}

.layers-stack-row.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}

.layers-stack-row.is-disabled {
  opacity: 0.55;
}

.layers-stack-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.layers-stack-meta strong {
  font-size: 0.85rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.layers-stack-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.layers-pro-empty {
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-control, 3px);
}

.layers-migrate-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-control, 3px);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

.layers-var-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
}

.layers-var-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.layers-var-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.layers-var-cats .chip.is-active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--text);
}

.layers-var-search {
  max-width: 170px;
  font-size: 0.78rem;
  padding: 4px 8px;
}

.orion-metrics-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.orion-metric-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--surface-2, var(--bg));
}

.orion-metric-row.is-inactive {
  opacity: 0.58;
}

.orion-metric-toggle {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  cursor: pointer;
  font-size: 0.85rem;
}

.orion-metric-order {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
