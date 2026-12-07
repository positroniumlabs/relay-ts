<script setup lang="ts">
import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import ColorInput from '@/src/components/ColorInput.vue';
import StudioGroup from '@/src/components/StudioGroup.vue';
import ToggleField from '@/src/components/ToggleField.vue';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import type {
  OverlayLayer,
  OverlayLayerKind,
  OverlayLayerStats,
  OverlayLayerVisibility,
  OverlayMediaEntry,
  OverlayMediaPatch,
} from '@/src/api/types';
import type { Section } from '@/src/overlay-studio';

const LAYER_TEMPLATES: {
  id: string;
  label: string;
  description: string;
  build: () => Omit<OverlayLayer, 'id' | 'z_index'>;
}[] = [
  {
    id: 'lower-third',
    label: 'Lower Third Pro',
    description: 'Edle Namens-/Titel-Karte unten links',
    build: () => ({
      name: 'Lower Third',
      kind: 'card',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 4,
      y: 80,
      width: 44,
      height: 12,
      opacity: 1,
      text: '{{streamer}} · {{tiktok}}',
      subtext: '{{title}}',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#0f172a@0.88',
        bg_gradient_end: '#1e293b@0.88',
        border_color: '#3b82f6@0.6',
        border_width: 2,
        border_radius: 10,
        glow_color: '#3b82f6@0.35',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1@0.9',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 24,
        subtext_size: 16,
        font_weight: 'bold',
        align: 'left',
        padding: 14,
      },
      animation: { enter: 'slide_left', enter_ms: 300, loop: 'none' },
    }),
  },
  {
    id: 'coin-goal',
    label: 'Coin-Goal Balken',
    description: 'Fortschrittsbalken live an Einnahmen-Coins gekoppelt',
    build: () => ({
      name: 'Coin-Ziel',
      kind: 'progress_bar',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 54,
      y: 4,
      width: 42,
      height: 12,
      opacity: 1,
      text: 'Tagesziel',
      subtext: 'Live-Zuschauer: {{viewers}} · {{money}}',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#0b1018@0.84',
        bg_gradient_end: '',
        border_color: '#3b82f6@0.5',
        border_width: 1,
        border_radius: 10,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#94a3b8@0.95',
        accent_color: '#22c55e',
        track_color: '#ffffff@0.15',
        font_size: 20,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'fade', enter_ms: 250, loop: 'none' },
    }),
  },
  {
    id: 'live-ticker',
    label: 'News-/Queue-Ticker',
    description: 'Durchlaufender Info-Balken unten',
    build: () => ({
      name: 'Stream-Ticker',
      kind: 'ticker',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 0,
      y: 94,
      width: 100,
      height: 6,
      opacity: 0.96,
      text: 'LIVE: {{streamer}} · Aktuell: {{queue_current}} · Als Nächstes: {{queue_next}} · Musik: {{music}}',
      subtext: '',
      speed: 85,
      separator: '   ◆   ',
      goal_source: 'manual',
      goal_target: 100,
      goal_value: 0,
      goal_unit: 'Pts',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#090d14@0.88',
        bg_gradient_end: '#111827@0.88',
        border_color: '#3b82f6@0.4',
        border_width: 1,
        border_radius: 0,
        glow_color: '',
        text_color: '#f8fafc',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 20,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'slide_up', enter_ms: 250, loop: 'none' },
    }),
  },
  {
    id: 'pause-hud',
    label: 'Pause-HUD Karte',
    description: 'Nur während Pause sichtbar (zeigt Song & Nächster)',
    build: () => ({
      name: 'Pause-Info',
      kind: 'card',
      enabled: true,
      locked: false,
      visible_when: 'paused',
      x: 24,
      y: 74,
      width: 52,
      height: 14,
      opacity: 1,
      text: 'Kurze Pause · Musik: {{music}}',
      subtext: 'Gleich geht es weiter mit: {{queue_current}}',
      speed: 90,
      separator: '   •   ',
      goal_source: 'manual',
      goal_target: 100,
      goal_value: 0,
      goal_unit: '',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#0f172a@0.9',
        bg_gradient_end: '#1e1b4b@0.88',
        border_color: '#f59e0b@0.65',
        border_width: 2,
        border_radius: 12,
        glow_color: '#f59e0b@0.35',
        text_color: '#ffffff',
        subtext_color: '#fde68a',
        accent_color: '#f59e0b',
        track_color: '#ffffff@0.14',
        font_size: 22,
        subtext_size: 15,
        font_weight: 'bold',
        align: 'center',
        padding: 14,
      },
      animation: { enter: 'scale', enter_ms: 280, loop: 'glow' },
    }),
  },
  {
    id: 'video-frame-neon',
    label: 'Video-Rahmen (Neon)',
    description: 'Leuchtender Rahmen um das Video (folgt Video-Layout)',
    build: () => ({
      name: 'Video-Rahmen',
      kind: 'video_frame',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 10,
      y: 5,
      width: 80,
      height: 90,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'manual',
      goal_target: 100,
      goal_value: 0,
      goal_unit: '',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      frame_style: 'neon_pulse',
      frame_follow_video: true,
      frame_padding: 0,
      style: {
        bg_color: 'rgba(0,0,0,0)',
        bg_gradient_end: '',
        border_color: '#3b82f6',
        border_width: 5,
        border_radius: 14,
        glow_color: '#3b82f6@0.8',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1@0.9',
        accent_color: '#38bdf8',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'fade', enter_ms: 250, loop: 'glow' },
    }),
  },
  {
    id: 'video-frame-hud',
    label: 'Kamera-Ecken (HUD)',
    description: 'Studio-Eckklammern mit optionalem Live-Label',
    build: () => ({
      name: 'HUD-Rahmen',
      kind: 'video_frame',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 10,
      y: 5,
      width: 80,
      height: 90,
      opacity: 1,
      text: 'LIVE · {{streamer}}',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'manual',
      goal_target: 100,
      goal_value: 0,
      goal_unit: '',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      frame_style: 'corners',
      frame_follow_video: true,
      frame_padding: 2,
      style: {
        bg_color: 'rgba(0,0,0,0)',
        bg_gradient_end: '',
        border_color: '#3b82f6@0.7',
        border_width: 5,
        border_radius: 10,
        glow_color: '#38bdf8@0.45',
        text_color: '#f8fafc',
        subtext_color: '#cbd5e1',
        accent_color: '#38bdf8',
        track_color: '#ffffff@0.14',
        font_size: 15,
        subtext_size: 13,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'fade', enter_ms: 250, loop: 'none' },
    }),
  },
  {
    id: 'gift-counter',
    label: 'Gift Counter Pro',
    description: 'Live Gift-Zähler, Top-Geschenk & Ziel-Fortschritt',
    build: () => ({
      name: 'Gift Counter Pro',
      kind: 'progress_bar',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 4,
      y: 12,
      width: 34,
      height: 11,
      opacity: 1,
      text: '{{gifts}} Gifts · {{coins}} Coins',
      subtext: 'Top: {{top_gift}} ({{top_gifter}})',
      speed: 90,
      separator: '   •   ',
      goal_source: 'gifts',
      goal_target: 500,
      goal_value: 0,
      goal_unit: 'Gifts',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#0f172a@0.9',
        bg_gradient_end: '#1e1b4b@0.9',
        border_color: '#f59e0b@0.65',
        border_width: 2,
        border_radius: 10,
        glow_color: '#f59e0b@0.35',
        text_color: '#ffffff',
        subtext_color: '#fde68a@0.95',
        accent_color: '#f59e0b',
        track_color: '#ffffff@0.15',
        font_size: 20,
        subtext_size: 13,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'slide_left', enter_ms: 300, loop: 'glow' },
    }),
  },
  {
    id: 'media-container',
    label: 'Medien-Layer (GIFs & Bilder)',
    description: 'Verwaltet alle gepinnten GIFs & Bilder gemeinsam in einer Ebene',
    build: () => ({
      name: 'Medien',
      kind: 'media',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      media_id: '',
      media_fit: 'contain',
      avoid_video: false,
      style: {
        bg_color: 'rgba(0,0,0,0)',
        bg_gradient_end: '',
        border_color: 'rgba(0,0,0,0)',
        border_width: 0,
        border_radius: 10,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'center',
        padding: 0,
      },
      animation: { enter: 'fade', enter_ms: 250, loop: 'none' },
    }),
  },
];

const VARIABLES: { token: string; label: string }[] = [
  { token: '{{streamer}}', label: 'Streamer' },
  { token: '{{tiktok}}', label: 'Handle' },
  { token: '{{title}}', label: 'Titel' },
  { token: '{{viewers}}', label: 'Zuschauer' },
  { token: '{{coins}}', label: 'Coins' },
  { token: '{{gifts}}', label: 'Gifts' },
  { token: '{{gifts_sent}}', label: 'Stückzahl' },
  { token: '{{gifters}}', label: 'Gifter' },
  { token: '{{session_gifts}}', label: 'Session-Gifts' },
  { token: '{{top_gift}}', label: 'Top-Gift' },
  { token: '{{top_gifter}}', label: 'Top-Gifter' },
  { token: '{{money}}', label: 'Umsatz' },
  { token: '{{queue_current}}', label: 'Regie aktuell' },
  { token: '{{queue_next}}', label: 'Regie nächster' },
  { token: '{{music}}', label: 'Musik' },
  { token: '{{time}}', label: 'Uhrzeit' },
  { token: '{{state}}', label: 'Status' },
  { token: '{{countdown}}', label: 'Timer' },
];

const VISIBILITY_OPTIONS: { value: OverlayLayerVisibility; label: string }[] = [
  { value: 'always', label: 'Immer anzeigen' },
  { value: 'live', label: 'Nur wenn Live' },
  { value: 'paused', label: 'Nur während Pause' },
  { value: 'manual_pause', label: 'Nur bei manueller Pause' },
  { value: 'disconnect', label: 'Nur bei Verbindungsverlust' },
  { value: 'offline', label: 'Nur wenn Streamer offline' },
  { value: 'media_playing', label: 'Nur bei lokalem Video' },
];

const KIND_LABELS: Record<OverlayLayerKind, string> = {
  card: 'Karte / Box',
  text: 'Freitext / Variablen',
  ticker: 'Lauftext (Ticker)',
  progress_bar: 'Ziel-Balken (Goal)',
  countdown: 'Timer / Countdown',
  video_frame: 'Videoframe-Rahmen',
  media: 'Medien-Ebene (GIFs & Bilder)',
};

const props = defineProps<{
  layers: OverlayLayer[];
  selectedId: string | null;
  selectedIds: string[];
  selectedMediaId?: string | null;
  layerStats: OverlayLayerStats | null;
  panelId: string;
  tabId: string;
  groupOpen: (section: Section, name: string, fallbackIdx: number) => boolean;
}>();

const emit = defineEmits<{
  (e: 'setGroupOpen', section: Section, name: string, open: boolean): void;
  (e: 'addKind', kind: OverlayLayerKind): void;
  (e: 'addTemplate', template: Omit<OverlayLayer, 'id' | 'z_index'>): void;
  (e: 'consolidateMedia'): void;
  (e: 'update:selectedMediaId', id: string | null): void;
  (e: 'alignSelected', edge: 'left' | 'center_x' | 'right' | 'top' | 'center_y' | 'bottom'): void;
  (e: 'exportPack'): void;
  (e: 'importPack', file: File): void;
}>();

const { store, applyOverlayMedia, refreshOverlayMedia } = useStore();
const { pushToast } = useToast();

const packInput = ref<HTMLInputElement | null>(null);
const mediaUploadInput = ref<HTMLInputElement | null>(null);
const uploadingMedia = ref(false);
const uploadMediaMode = ref<'pinned' | 'alert'>('pinned');
const busyMediaId = ref<string | null>(null);
const mediaEntries = computed(() => store.overlayMedia?.entries ?? []);
const soundboardPads = computed(() => store.soundboard?.sounds ?? []);
const activeTriggerId = computed(() => store.overlayMedia?.active_trigger?.id ?? null);
const selectedMediaEntry = computed<OverlayMediaEntry | null>(
  () => mediaEntries.value.find((e) => e.id === props.selectedMediaId) ?? mediaEntries.value[0] ?? null,
);

const oldSingleMediaLayers = computed(() =>
  props.layers.filter((l) => l.kind === 'media' && Boolean(l.media_id)),
);

const isUnifiedMediaSelected = computed(
  () => Boolean(selectedLayer.value && selectedLayer.value.kind === 'media' && !selectedLayer.value.media_id),
);

async function onMediaFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  uploadingMedia.value = true;
  try {
    const res = await api.overlayMedia.upload(file, { mode: uploadMediaMode.value });
    if (uploadMediaMode.value === 'pinned' && !res.entry.visible) {
      const shown = await api.overlayMedia.show(res.entry.id);
      applyOverlayMedia(shown.state);
    } else {
      applyOverlayMedia(res.state);
    }
    emit('update:selectedMediaId', res.entry.id);
    pushToast(`„${res.entry.name}“ hochgeladen.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    uploadingMedia.value = false;
  }
}

async function patchMediaEntry(id: string, patch: OverlayMediaPatch): Promise<void> {
  busyMediaId.value = id;
  try {
    const res = await api.overlayMedia.update(id, patch);
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
    await refreshOverlayMedia();
  } finally {
    busyMediaId.value = null;
  }
}

async function triggerMediaEntry(entry: OverlayMediaEntry): Promise<void> {
  busyMediaId.value = entry.id;
  try {
    const res =
      entry.mode === 'pinned'
        ? entry.visible
          ? await api.overlayMedia.hide(entry.id)
          : await api.overlayMedia.show(entry.id)
        : await api.overlayMedia.trigger(entry.id);
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyMediaId.value = null;
  }
}

async function deleteMediaAsset(entry: OverlayMediaEntry): Promise<void> {
  busyMediaId.value = entry.id;
  try {
    const res = await api.overlayMedia.remove(entry.id);
    applyOverlayMedia(res.state);
    if (props.selectedMediaId === entry.id) emit('update:selectedMediaId', null);
    pushToast(`„${entry.name}“ gelöscht.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyMediaId.value = null;
  }
}

async function stopAllMedia(): Promise<void> {
  try {
    const res = await api.overlayMedia.stop();
    applyOverlayMedia(res.state);
    pushToast('Alle Overlay-Medien ausgeblendet.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

async function consolidateOldMediaLayers(): Promise<void> {
  for (const layer of oldSingleMediaLayers.value) {
    if (!layer.media_id) continue;
    const entry = mediaEntries.value.find((e) => e.id === layer.media_id);
    if (entry && (!entry.visible || entry.mode !== 'pinned')) {
      try {
        const res = await api.overlayMedia.update(entry.id, { mode: 'pinned', visible: true });
        applyOverlayMedia(res.state);
      } catch {
        /* ignore missing file */
      }
    }
  }
  emit('consolidateMedia');
  pushToast('Bilder wurden in den zentralen Medien-Layer gebündelt.', 'success');
}

const selectedLayer = computed(
  () => props.layers.find((layer) => layer.id === props.selectedId) ?? null,
);

function insertToken(token: string): void {
  if (!selectedLayer.value) return;
  const current = selectedLayer.value.text;
  selectedLayer.value.text = current ? `${current} ${token}` : token;
}

function onPackFile(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) emit('importPack', file);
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
    <input
      ref="mediaUploadInput"
      class="sr-only"
      type="file"
      accept=".png,.jpg,.jpeg,.webp,.gif,.svg,image/*"
      @change="onMediaFileSelected"
    />

    <div v-if="oldSingleMediaLayers.length > 0" class="layers-migrate-bar">
      <span class="small">
        {{ oldSingleMediaLayers.length }} einzelne Bild-Ebene(n) können zu einem gemeinsamen Medien-Layer gebündelt werden.
      </span>
      <button type="button" class="btn btn-primary btn-xs" @click="consolidateOldMediaLayers">
        In Medien-Layer bündeln
      </button>
    </div>

    <div class="layers-pro-presets">
      <span class="muted small">Starter-Vorlagen:</span>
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

    <div v-if="(selectedIds.length > 0 || selectedLayer) && !isUnifiedMediaSelected" class="layers-align-bar">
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
            <label for="layer-visible-when">Sichtbarkeit (Regel)</label>
            <select id="layer-visible-when" v-model="selectedLayer.visible_when">
              <option v-for="opt in VISIBILITY_OPTIONS" :key="opt.value" :value="opt.value">
                {{ opt.label }}
              </option>
            </select>
          </div>
          <div class="field">
            <label for="layer-id-ro">ID (für Automationen/API)</label>
            <input id="layer-id-ro" :value="selectedLayer.id" type="text" readonly class="mono" />
          </div>
        </div>

        <ToggleField v-model="selectedLayer.enabled" label="Ebene aktiviert" />
        <ToggleField
          v-if="!isUnifiedMediaSelected"
          v-model="selectedLayer.locked"
          label="Position auf Vorschau sperren"
        />

        <div v-if="!isUnifiedMediaSelected" class="field">
          <label for="layer-text">
            {{
              selectedLayer.kind === 'ticker'
                ? 'Ticker-Texte (eine Zeile = ein Eintrag)'
                : selectedLayer.kind === 'video_frame'
                  ? 'Rahmen-Badge oben (optional, leer = nur Rahmen)'
                  : selectedLayer.kind === 'media'
                    ? 'Bildunterschrift (optional, leer = nur Bild)'
                    : 'Haupttext / Label'
            }}
          </label>
          <textarea
            id="layer-text"
            v-model="selectedLayer.text"
            :rows="selectedLayer.kind === 'ticker' ? 5 : 2"
            maxlength="4000"
            style="resize: vertical"
          ></textarea>
          <p v-if="selectedLayer.kind === 'ticker'" class="field-hint">
            Mehrere Zeilen laufen automatisch nacheinander mit Trennzeichen durch (bis 4.000 Zeichen).
          </p>
          <div class="layers-token-bar">
            <button
              v-for="v in VARIABLES"
              :key="v.token"
              type="button"
              class="chip"
              :title="`${v.token} einfügen`"
              @click="insertToken(v.token)"
            >
              {{ v.label }}
            </button>
          </div>
        </div>

        <div v-if="!isUnifiedMediaSelected" class="field">
          <label for="layer-subtext">Untertext (optional)</label>
          <input id="layer-subtext" v-model="selectedLayer.subtext" type="text" maxlength="500" />
        </div>
      </StudioGroup>

      <StudioGroup
        v-if="
          selectedLayer.kind === 'media' ||
          selectedLayer.kind === 'progress_bar' ||
          selectedLayer.kind === 'ticker' ||
          selectedLayer.kind === 'countdown' ||
          selectedLayer.kind === 'video_frame'
        "
        title="Widget-Einstellungen"
        :open="groupOpen('layers', 'widget', 1)"
        @update:open="$emit('setGroupOpen', 'layers', 'widget', $event)"
      >
        <div v-if="selectedLayer.kind === 'media' && !selectedLayer.media_id" class="layers-media-panel">
          <div class="layers-media-bar">
            <select v-model="uploadMediaMode" aria-label="Standard-Modus beim Upload" style="max-width: 200px">
              <option value="pinned">Als Pinned (dauerhaft)</option>
              <option value="alert">Als Alert (One-Shot)</option>
            </select>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              :disabled="uploadingMedia"
              @click="mediaUploadInput?.click()"
            >
              {{ uploadingMedia ? 'Lädt hoch…' : '+ GIF / Bild hochladen' }}
            </button>
            <button
              v-if="mediaEntries.length > 0"
              type="button"
              class="btn btn-ghost btn-sm"
              @click="stopAllMedia"
            >
              Alle ausblenden
            </button>
          </div>

          <p v-if="mediaEntries.length === 0" class="field-hint">
            Noch keine GIFs oder Bilder hochgeladen. Änderungen an Medien werden live ohne Sink-Neustart eingeblendet.
          </p>

          <template v-else>
            <div class="layers-media-grid" role="list" aria-label="Medien im Medien-Layer">
              <div
                v-for="entry in mediaEntries"
                :key="entry.id"
                role="listitem"
                class="layers-media-card"
                :class="{
                  'is-selected': selectedMediaEntry?.id === entry.id,
                  'is-live': entry.visible || activeTriggerId === entry.id,
                }"
                @click="emit('update:selectedMediaId', entry.id)"
              >
                <img
                  :src="api.overlayMedia.fileUrl(entry.id)"
                  :alt="entry.name"
                  class="layers-media-thumb"
                />
                <div class="layers-media-meta">
                  <strong>{{ entry.name }}</strong>
                  <span class="mono muted">
                    {{ entry.animated ? 'GIF' : 'IMG' }} · {{ entry.mode === 'pinned' ? 'PINNED' : `${Math.round(entry.duration_ms / 1000)}s` }}
                  </span>
                </div>
                <button
                  type="button"
                  class="btn btn-xs"
                  :class="entry.visible || activeTriggerId === entry.id ? 'btn-primary' : 'btn-secondary'"
                  :disabled="busyMediaId === entry.id"
                  @click.stop="triggerMediaEntry(entry)"
                >
                  {{ entry.mode === 'pinned' ? (entry.visible ? 'Aus' : 'Ein') : '▶' }}
                </button>
              </div>
            </div>

            <div v-if="selectedMediaEntry" class="studio-grid">
              <div class="field">
                <label for="om-name">Name</label>
                <input
                  id="om-name"
                  :value="selectedMediaEntry.name"
                  type="text"
                  @change="patchMediaEntry(selectedMediaEntry.id, { name: ($event.target as HTMLInputElement).value })"
                />
              </div>
              <div class="field">
                <label for="om-mode">Modus</label>
                <select
                  id="om-mode"
                  :value="selectedMediaEntry.mode"
                  @change="patchMediaEntry(selectedMediaEntry.id, { mode: ($event.target as HTMLSelectElement).value as 'pinned' | 'alert' })"
                >
                  <option value="pinned">Pinned (dauerhaft im Medien-Layer)</option>
                  <option value="alert">Alert (zeitlich begrenzt)</option>
                </select>
              </div>
              <div class="field">
                <label for="om-width">Breite (px)</label>
                <input
                  id="om-width"
                  :value="selectedMediaEntry.render_width"
                  type="range"
                  min="48"
                  max="1280"
                  step="8"
                  @change="patchMediaEntry(selectedMediaEntry.id, { render_width: Number(($event.target as HTMLInputElement).value) })"
                />
                <p class="field-hint mono">{{ selectedMediaEntry.render_width }} px</p>
              </div>
              <div class="field">
                <label for="om-opacity">Deckkraft (%)</label>
                <input
                  id="om-opacity"
                  :value="selectedMediaEntry.opacity"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  @change="patchMediaEntry(selectedMediaEntry.id, { opacity: Number(($event.target as HTMLInputElement).value) })"
                />
                <p class="field-hint mono">{{ Math.round(selectedMediaEntry.opacity * 100) }} %</p>
              </div>
              <div class="field">
                <label for="om-x">Position X (%)</label>
                <input
                  id="om-x"
                  :value="selectedMediaEntry.position_x"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  @change="patchMediaEntry(selectedMediaEntry.id, { position_x: Number(($event.target as HTMLInputElement).value) })"
                />
                <p class="field-hint mono">{{ selectedMediaEntry.position_x }} %</p>
              </div>
              <div class="field">
                <label for="om-y">Position Y (%)</label>
                <input
                  id="om-y"
                  :value="selectedMediaEntry.position_y"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  @change="patchMediaEntry(selectedMediaEntry.id, { position_y: Number(($event.target as HTMLInputElement).value) })"
                />
                <p class="field-hint mono">{{ selectedMediaEntry.position_y }} %</p>
              </div>
              <div v-if="selectedMediaEntry.mode === 'alert'" class="field">
                <label for="om-dur">Dauer (ms)</label>
                <input
                  id="om-dur"
                  :value="selectedMediaEntry.duration_ms"
                  type="number"
                  min="250"
                  max="120000"
                  step="250"
                  @change="patchMediaEntry(selectedMediaEntry.id, { duration_ms: Number(($event.target as HTMLInputElement).value) })"
                />
              </div>
              <div class="field">
                <label for="om-pad">Soundboard-Pad Kopplung</label>
                <select
                  id="om-pad"
                  :value="selectedMediaEntry.soundboard_pad_id ?? ''"
                  @change="patchMediaEntry(selectedMediaEntry.id, { soundboard_pad_id: ($event.target as HTMLSelectElement).value || null })"
                >
                  <option value="">Keine Verknüpfung</option>
                  <option v-for="pad in soundboardPads" :key="pad.id" :value="pad.id">
                    {{ pad.name }} ({{ pad.kind.toUpperCase() }})
                  </option>
                </select>
              </div>
              <div class="field" style="align-self: end">
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  :disabled="busyMediaId === selectedMediaEntry.id"
                  @click="deleteMediaAsset(selectedMediaEntry)"
                >
                  Medium löschen
                </button>
              </div>
            </div>
          </template>
        </div>

        <div v-else-if="selectedLayer.kind === 'media'" class="layers-media-panel">
          <p class="field-hint">
            Einzelbild-Ebene. Oben über „In Medien-Layer bündeln“ kannst du alle Medien in einem gemeinsamen Medien-Layer verwalten.
          </p>
        </div>

        <div v-else-if="selectedLayer.kind === 'progress_bar'" class="studio-grid">
          <div class="field">
            <label for="layer-goal-source">Datenquelle</label>
            <select id="layer-goal-source" v-model="selectedLayer.goal_source">
              <option value="coins">Live Coins (Einnahmen)</option>
              <option value="gifts">Live Gifts (TokTracker)</option>
              <option value="viewers">Live Zuschauer</option>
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
            <label for="layer-frame-padding">Abstand zum Video (px)</label>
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
              label="Video-Layout automatisch folgen"
              @update:model-value="selectedLayer.frame_follow_video = $event"
            />
          </div>
        </div>
      </StudioGroup>

      <StudioGroup
        v-if="!isUnifiedMediaSelected"
        title="Geometrie & Design"
        :open="groupOpen('layers', 'design', 2)"
        @update:open="$emit('setGroupOpen', 'layers', 'design', $event)"
      >
        <div class="studio-grid">
          <p
            v-if="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            class="field-hint"
            style="grid-column: 1 / -1; margin-top: 0"
          >
            Position &amp; Größe folgen automatisch dem aktiven Video-Layout. Für freie Positionierung oben
            „Video-Layout automatisch folgen“ deaktivieren.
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
            <label for="layer-align">Ausrichtung</label>
            <select id="layer-align" v-model="selectedLayer.style.align">
              <option value="left">Links</option>
              <option value="center">Zentriert</option>
              <option value="right">Rechts</option>
            </select>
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
            <label for="layer-text-color">Textfarbe</label>
            <ColorInput id="layer-text-color" v-model="selectedLayer.style.text_color" alpha />
          </div>
          <div class="field">
            <label for="layer-accent-color">Akzentfarbe</label>
            <ColorInput id="layer-accent-color" v-model="selectedLayer.style.accent_color" alpha />
          </div>
          <div class="field">
            <label for="layer-border-color">Rahmenfarbe</label>
            <ColorInput id="layer-border-color" v-model="selectedLayer.style.border_color" alpha />
          </div>
          <div class="field">
            <label for="layer-glow-color">Glow-Farbe</label>
            <ColorInput id="layer-glow-color" v-model="selectedLayer.style.glow_color" alpha />
          </div>
        </div>
      </StudioGroup>

      <StudioGroup
        v-else
        title="Gesamt-Deckkraft (Medien-Layer)"
        :open="groupOpen('layers', 'design', 2)"
        @update:open="$emit('setGroupOpen', 'layers', 'design', $event)"
      >
        <div class="studio-grid">
          <div class="field">
            <label for="layer-opacity">Gesamt-Deckkraft</label>
            <input id="layer-opacity" v-model.number="selectedLayer.opacity" type="number" min="0" max="1" step="0.05" />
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

.layers-media-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.layers-media-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.layers-media-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.layers-media-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--surface-2, var(--bg));
  cursor: pointer;
}

.layers-media-card.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}

.layers-media-card.is-live {
  border-color: var(--success, #22c55e);
}

.layers-media-thumb {
  width: 36px;
  height: 36px;
  object-fit: contain;
  background: #000;
  border-radius: 2px;
  flex-shrink: 0;
}

.layers-media-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  font-size: 0.78rem;
}

.layers-media-meta strong {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
