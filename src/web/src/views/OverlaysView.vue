<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  ChatOverlay,
  ClockOverlay,
  GiftAlertOverlay,
  OverlayLayer,
  OverlayLayerKind,
  OverlayLayerStats,
  OverlayMediaPatch,
  OverlayPosition,
  OverlayScene,
  Settings,
  SettingsUpdate,
  StreamerOverlays,
  StreamerOverlaysInput,
  TextOverlay,
  VersionOverlay,
  VideoLayout,
} from '@/src/api/types';
import OverlayStudioPreview from '@/src/components/OverlayStudioPreview.vue';
import StudioChatTab from '@/src/components/studio/StudioChatTab.vue';
import StudioClockTab from '@/src/components/studio/StudioClockTab.vue';
import StudioEarningsTab from '@/src/components/studio/StudioEarningsTab.vue';
import StudioHudTab from '@/src/components/studio/StudioHudTab.vue';
import StudioLayerOverview from '@/src/components/studio/StudioLayerOverview.vue';
import StudioLayersTab from '@/src/components/studio/StudioLayersTab.vue';
import StudioLogoTab from '@/src/components/studio/StudioLogoTab.vue';
import StudioTextTab from '@/src/components/studio/StudioTextTab.vue';
import StudioVersionTab from '@/src/components/studio/StudioVersionTab.vue';
import StudioCrtTab from '@/src/components/studio/StudioCrtTab.vue';
import StudioGiftAlertsTab from '@/src/components/studio/StudioGiftAlertsTab.vue';
import StudioVideoTab from '@/src/components/studio/StudioVideoTab.vue';
import { confirmAction } from '@/src/composables/useConfirm';
import { useMediaQuery } from '@/src/composables/useMediaQuery';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { useUnsavedChanges } from '@/src/composables/useUnsavedChanges';
import { POSITIONS, PREVIEW_ASPECTS, SECTIONS } from '@/src/overlay-studio';
import type { OverlayGeometry, PreviewAspect, Section, StudioPreviewItem } from '@/src/overlay-studio';


const { store, refreshStatus, applyOverlayMedia } = useStore();
const { pushToast } = useToast();

const loading = ref(true);
const loadError = ref('');
const saving = ref(false);
const scenes = ref<OverlayScene[]>([]);
const activeSceneId = ref<string | null>(null);
const selectedSceneId = ref('');
const newSceneName = ref('');
const sceneBusy = ref(false);
const draft = ref<StreamerOverlays | null>(null);
const settings = ref<Settings | null>(null);
const settingsBaseline = ref<Settings | null>(null);
const activeSection = ref<Section>('chat');
const previewAspect = ref<PreviewAspect>('9:16');
const sample = ref(true);
const previewUrl = ref('');
const previewError = ref('');
const sendingTest = ref(false);
const sendingGiftTest = ref(false);
const positioning = ref(false);
const compact = useMediaQuery('(max-width: 1100px)');
const previewCollapsed = ref(false);
const selectedMediaId = ref<string | null>(null);
const selectedLayerId = ref<string | null>(null);
const selectedLayerIds = ref<string[]>([]);
const layerStats = ref<OverlayLayerStats | null>(null);

function makeLayerDefaults(kind: OverlayLayerKind): Omit<OverlayLayer, 'id' | 'z_index'> {
  const names: Record<OverlayLayerKind, string> = {
    card: 'Info-Karte',
    text: 'Text-Ebene',
    ticker: 'Stream-Ticker',
    progress_bar: 'Ziel-Balken',
    countdown: 'Countdown',
    video_frame: 'Video-Rahmen',
    media: 'Medien',
  };
  const isVideoFrame = kind === 'video_frame';
  const isMedia = kind === 'media';
  return {
    name: names[kind],
    kind,
    enabled: true,
    locked: false,
    visible_when: 'always',
    x: kind === 'ticker' ? 0 : isVideoFrame ? 10 : isMedia ? 0 : 6,
    y: kind === 'ticker' ? 93 : isVideoFrame ? 5 : isMedia ? 0 : 10,
    width: kind === 'ticker' ? 100 : isVideoFrame ? 80 : isMedia ? 100 : kind === 'progress_bar' ? 42 : 34,
    height: kind === 'ticker' ? 7 : isVideoFrame ? 90 : isMedia ? 100 : kind === 'progress_bar' ? 12 : 10,
    opacity: 1,
    text:
      kind === 'progress_bar'
        ? 'Ziel'
        : kind === 'ticker'
          ? 'Willkommen im Stream · {{streamer}} · Live: {{viewers}} Zuschauer'
          : kind === 'countdown' || isVideoFrame || isMedia
            ? ''
            : kind === 'card'
              ? '{{streamer}}'
              : 'Live: {{viewers}} Zuschauer',
    subtext: kind === 'card' ? '{{title}}' : '',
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
    frame_style: isVideoFrame ? 'neon_pulse' : 'solid',
    frame_follow_video: true,
    frame_padding: 0,
    media_id: '',
    media_fit: 'contain',
    avoid_video: false,
    style: {
      bg_color: isVideoFrame || isMedia ? 'rgba(0,0,0,0)' : '#0f172a@0.82',
      bg_gradient_end: '',
      border_color: isVideoFrame ? '#3b82f6' : isMedia ? 'rgba(0,0,0,0)' : '#3b82f6@0.45',
      border_width: isVideoFrame ? 5 : isMedia ? 0 : 1,
      border_radius: kind === 'ticker' ? 0 : isVideoFrame ? 14 : isMedia ? 10 : 8,
      glow_color: isVideoFrame ? '#3b82f6@0.75' : '',
      text_color: '#ffffff',
      subtext_color: '#e2e8f0@0.8',
      accent_color: isVideoFrame ? '#38bdf8' : '#3b82f6',
      track_color: '#ffffff@0.14',
      font_size: isVideoFrame || isMedia ? 16 : 24,
      subtext_size: 16,
      font_weight: 'bold',
      align: 'left',
      padding: isMedia ? 0 : 14,
    },
    animation: { enter: 'fade', enter_ms: 250, loop: 'none' },
  };
}

function nextLayerId(prefix = 'layer'): string {
  const existing = new Set((draft.value?.layers ?? []).map((l) => l.id));
  const clean = prefix.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'layer';
  if (!existing.has(clean)) return clean;
  let i = 2;
  while (existing.has(`${clean}-${i}`)) i += 1;
  return `${clean}-${i}`;
}

function selectLayer(id: string, multi: boolean): void {
  if (multi) {
    const idx = selectedLayerIds.value.indexOf(id);
    if (idx >= 0) {
      selectedLayerIds.value = selectedLayerIds.value.filter((entry) => entry !== id);
      if (selectedLayerId.value === id) {
        selectedLayerId.value = selectedLayerIds.value[0] ?? null;
      }
    } else {
      selectedLayerIds.value = [...selectedLayerIds.value, id];
      selectedLayerId.value = id;
    }
  } else {
    selectedLayerId.value = id;
    selectedLayerIds.value = [id];
  }
}

function addLayerFromTemplate(tpl: Omit<OverlayLayer, 'id' | 'z_index'>): void {
  if (!draft.value) return;
  draft.value.layers ??= [];
  if (draft.value.layers.length >= 40) {
    pushToast('Maximal 40 Pro-Ebenen erlaubt.', 'info');
    return;
  }
  const existingNames = new Set(draft.value.layers.map((item) => item.name.trim().toLowerCase()));
  let resolvedName = tpl.name;
  if (tpl.kind === 'media' && !tpl.media_id && existingNames.has(resolvedName.toLowerCase())) {
    let idx = 2;
    while (existingNames.has(`${tpl.name} ${idx}`.toLowerCase())) idx += 1;
    resolvedName = `${tpl.name} ${idx}`;
  }
  const maxZ = draft.value.layers.reduce((acc, item) => Math.max(acc, item.z_index), 0);
  const created: OverlayLayer = {
    ...clone(tpl),
    name: resolvedName,
    id: nextLayerId(resolvedName),
    z_index: maxZ + 10,
  };
  draft.value.layers.push(created);
  selectLayer(created.id, false);
  pushHistory();
  schedulePreview(true);
}

function addLayerKind(kind: OverlayLayerKind): void {
  addLayerFromTemplate(makeLayerDefaults(kind));
}

async function onMediaPatch(
  id: string,
  patch: OverlayMediaPatch,
  commit: boolean,
): Promise<void> {
  const state = store.overlayMedia;
  if (state) {
    const idx = state.entries.findIndex((e) => e.id === id);
    if (idx >= 0) {
      const updatedEntries = [...state.entries];
      updatedEntries[idx] = { ...updatedEntries[idx]!, ...patch };
      applyOverlayMedia({ ...state, entries: updatedEntries });
    }
  }
  if (!commit) return;
  try {
    const res = await api.overlayMedia.update(id, patch);
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

function selectMediaItem(id: string | null): void {
  selectedMediaId.value = id;
  if (!id) return;
  const entry = store.overlayMedia?.entries.find((e) => e.id === id);
  const unifiedLayers = [...(draft.value?.layers ?? [])]
    .filter((l) => l.kind === 'media' && !l.media_id)
    .sort((a, b) => a.z_index - b.z_index);
  const mediaLayer =
    (entry?.layer_id ? unifiedLayers.find((l) => l.id === entry.layer_id) : undefined) ??
    unifiedLayers[0];
  if (mediaLayer) {
    selectLayer(mediaLayer.id, false);
    selectSection('layers', { focus: false, announce: false });
  }
}

function consolidateMediaLayers(): void {
  if (!draft.value) return;
  const layers = draft.value.layers ?? [];
  const legacy = layers.filter((l) => l.kind === 'media' && Boolean(l.media_id));
  if (legacy.length === 0) return;

  let unified = layers.find((l) => l.kind === 'media' && !l.media_id);
  const kept = layers.filter((l) => !(l.kind === 'media' && Boolean(l.media_id)));
  if (!unified) {
    const base = makeLayerDefaults('media');
    unified = {
      ...base,
      id: nextLayerId('medien'),
      z_index: Math.max(10, ...kept.map((l) => l.z_index), 0) + 10,
    };
    kept.push(unified);
  }
  draft.value.layers = kept;
  selectLayer(unified.id, false);
  pushHistory();
  schedulePreview(true);
}

function duplicateLayer(id: string): void {
  const layers = draft.value?.layers;
  const src = layers?.find((item) => item.id === id);
  if (!layers || !src || layers.length >= 40) return;
  const copy: OverlayLayer = {
    ...clone(src),
    id: nextLayerId(`${src.id}-copy`),
    name: `${src.name} (Kopie)`,
    x: Math.min(90, Math.round((src.x + 2) * 10) / 10),
    y: Math.min(90, Math.round((src.y + 2) * 10) / 10),
    z_index: layers.reduce((acc, item) => Math.max(acc, item.z_index), 0) + 10,
  };
  layers.push(copy);
  selectLayer(copy.id, false);
  pushHistory();
  schedulePreview(true);
}

function removeLayer(id: string): void {
  if (!draft.value?.layers) return;
  draft.value.layers = draft.value.layers.filter((item) => item.id !== id);
  selectedLayerIds.value = selectedLayerIds.value.filter((entry) => entry !== id);
  if (selectedLayerId.value === id) {
    selectedLayerId.value = draft.value.layers[0]?.id ?? null;
  }
  pushHistory();
  schedulePreview(true);
}

function moveLayerZ(id: string, direction: 'up' | 'down'): void {
  const layers = draft.value?.layers;
  if (!layers || layers.length < 2) return;
  const sorted = [...layers].sort((a, b) => a.z_index - b.z_index);
  const idx = sorted.findIndex((item) => item.id === id);
  if (idx < 0) return;
  const swapIdx = direction === 'up' ? idx + 1 : idx - 1;
  if (swapIdx < 0 || swapIdx >= sorted.length) return;
  [sorted[idx], sorted[swapIdx]] = [sorted[swapIdx]!, sorted[idx]!];
  sorted.forEach((item, i) => {
    item.z_index = (i + 1) * 10;
  });
  pushHistory();
  schedulePreview(true);
}

function alignSelectedLayers(edge: 'left' | 'center_x' | 'right' | 'top' | 'center_y' | 'bottom'): void {
  const layers = draft.value?.layers;
  if (!layers) return;
  const targets = selectedLayerIds.value.length > 0
    ? layers.filter((l) => selectedLayerIds.value.includes(l.id) && !l.locked)
    : layers.filter((l) => l.id === selectedLayerId.value && !l.locked);
  for (const layer of targets) {
    if (edge === 'left') layer.x = 4;
    if (edge === 'center_x') layer.x = Math.round(((100 - layer.width) / 2) * 10) / 10;
    if (edge === 'right') layer.x = Math.round((96 - layer.width) * 10) / 10;
    if (edge === 'top') layer.y = 4;
    if (edge === 'center_y') layer.y = Math.round(((100 - layer.height) / 2) * 10) / 10;
    if (edge === 'bottom') layer.y = Math.round((96 - layer.height) * 10) / 10;
  }
  if (targets.length > 0) {
    pushHistory();
    schedulePreview(true);
  }
}

function onLayerPatch(id: string, patch: Partial<OverlayLayer>, commit: boolean): void {
  const layer = draft.value?.layers?.find((item) => item.id === id);
  if (!layer) return;
  Object.assign(layer, patch);
  if (commit) {
    pushHistory();
    schedulePreview(true);
  }
}

function exportLayerPack(): void {
  const layers = draft.value?.layers ?? [];
  const blob = new Blob([JSON.stringify({ layers }, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `relay-layers-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importLayerPack(file: File): Promise<void> {
  if (!draft.value) return;
  try {
    const raw = JSON.parse(await file.text()) as unknown;
    const list = Array.isArray(raw)
      ? raw
      : raw && typeof raw === 'object' && Array.isArray((raw as { layers?: unknown[] }).layers)
        ? (raw as { layers: unknown[] }).layers
        : null;
    if (!list) throw new Error('Das JSON enthält kein gültiges Ebenen-Paket (`layers`).');
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Partial<OverlayLayer>;
      const tpl = {
        ...makeLayerDefaults((e.kind as OverlayLayerKind) ?? 'text'),
        ...e,
        style: { ...makeLayerDefaults((e.kind as OverlayLayerKind) ?? 'text').style, ...(e.style ?? {}) },
        animation: { ...makeLayerDefaults((e.kind as OverlayLayerKind) ?? 'text').animation, ...(e.animation ?? {}) },
      };
      addLayerFromTemplate(tpl);
    }
    pushToast(`${list.length} Ebene(n) importiert – noch nicht gespeichert.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

async function refreshLayerStats(): Promise<void> {
  try {
    const res = await api.overlays.layers.list();
    layerStats.value = res.stats;
  } catch {
    /* optional telemetry */
  }
}

function toggleCoreModule(section: Section): void {
  if (!draft.value) return;
  switch (section) {
    case 'video':
      if (settings.value?.video.layout) {
        settings.value.video.layout.enabled = !settings.value.video.layout.enabled;
      }
      break;
    case 'chat':
      draft.value.chat.chat_monitor_enabled = !(draft.value.chat.chat_monitor_enabled !== false);
      break;
    case 'status':
      draft.value.chat.top_banner_enabled = !(draft.value.chat.top_banner_enabled !== false);
      break;
    case 'queue':
      draft.value.chat.queue_enabled = !draft.value.chat.queue_enabled;
      break;
    case 'clock':
      draft.value.clock.enabled = !draft.value.clock.enabled;
      break;
    case 'text':
      draft.value.text.enabled = !draft.value.text.enabled;
      break;
    case 'logo':
      draft.value.logo.enabled = !draft.value.logo.enabled;
      break;
    case 'crt':
      if (draft.value.crt) draft.value.crt.enabled = !draft.value.crt.enabled;
      break;
    case 'gift_alerts':
      if (draft.value.gift_alerts) draft.value.gift_alerts.enabled = !draft.value.gift_alerts.enabled;
      break;
    case 'version':
      if (draft.value.version) draft.value.version.enabled = !draft.value.version.enabled;
      break;
    case 'earnings':
      if (settings.value?.earnings) {
        settings.value.earnings.overlay_enabled = !settings.value.earnings.overlay_enabled;
      }
      break;
  }
  pushHistory();
  schedulePreview(true);
}

function positionToPercent(pos: OverlayPosition): { x: number; y: number } {
  return {
    x: pos.endsWith('right') ? 60 : 4,
    y: pos.startsWith('bottom') ? 84 : 4,
  };
}

function promoteCoreModule(target: 'clock' | 'text' | 'earnings'): void {
  if (!draft.value) return;
  if (target === 'clock') {
    const c = draft.value.clock;
    const coords = positionToPercent(c.position);
    const tpl = makeLayerDefaults('text');
    addLayerFromTemplate({
      ...tpl,
      name: 'Uhrzeit (Pro)',
      text: '{{time}}',
      subtext: '{{date}}',
      x: coords.x,
      y: coords.y,
      width: 22,
      height: 9,
      style: {
        ...tpl.style,
        font_size: c.font_size,
        text_color: c.font_color,
        bg_color: c.show_box ? c.box_color : '#000000@0',
      },
    });
    c.enabled = false;
  } else if (target === 'text') {
    const t = draft.value.text;
    const coords = positionToPercent(t.position);
    const isTicker = Boolean(t.marquee);
    const tpl = makeLayerDefaults(isTicker ? 'ticker' : 'text');
    addLayerFromTemplate({
      ...tpl,
      name: isTicker ? 'Ticker (Pro)' : 'Freitext (Pro)',
      text: t.text || 'Text',
      subtext: '',
      speed: t.speed || 90,
      x: isTicker ? 0 : coords.x,
      y: coords.y,
      width: isTicker ? 100 : 38,
      height: isTicker ? 7 : 10,
      style: {
        ...tpl.style,
        font_size: t.font_size,
        text_color: t.font_color,
        bg_color: t.show_box ? t.box_color : '#000000@0',
      },
    });
    t.enabled = false;
  } else if (target === 'earnings' && settings.value?.earnings) {
    const e = settings.value.earnings;
    const coords = positionToPercent(e.overlay_position);
    const tpl = makeLayerDefaults('card');
    addLayerFromTemplate({
      ...tpl,
      name: 'Einnahmen (Pro)',
      text: '{{coins}} Coins · {{money}}',
      subtext: 'Zuschauer: {{viewers}}',
      x: coords.x,
      y: coords.y,
      width: 34,
      height: 11,
      style: {
        ...tpl.style,
        font_size: e.overlay_font_size,
        text_color: e.overlay_font_color,
        bg_color: e.overlay_show_box ? e.overlay_box_color : '#000000@0',
      },
    });
    e.overlay_enabled = false;
  }
  selectSection('layers', { focus: false, announce: true });
  pushToast('Als frei platzierbare Pro-Ebene übernommen.', 'success');
}

const history = ref<string[]>([]);
const historyIndex = ref(-1);
const canUndo = computed(() => historyIndex.value > 0);
const canRedo = computed(() => historyIndex.value < history.value.length - 1);
const groupState = reactive<Record<string, boolean>>({});
let historyTimer: number | null = null;
const chatTest = reactive({ username: 'Testuser', text: 'Das Overlay sieht gut aus! 🔥' });
let initialSnapshot = '';
let initialEarningsSnapshot = '';
let initialLayoutSnapshot = '';
let previewTimer: number | null = null;
let previewController: AbortController | null = null;
let previewObjectUrl = '';

const chatStatus = computed(() => store.status?.chat ?? null);
const chat = computed(() => draft.value?.chat ?? null);
const clock = computed(() => draft.value?.clock ?? null);
const text = computed(() => draft.value?.text ?? null);
const logo = computed(() => draft.value?.logo ?? null);
const versionOverlay = computed(() => draft.value?.version ?? null);
const crtOverlay = computed(() => draft.value?.crt ?? null);
const giftAlerts = computed(() => draft.value?.gift_alerts ?? null);
const earnings = computed(() => settings.value?.earnings ?? null);
const videoLayout = computed<VideoLayout | null>(() => settings.value?.video.layout ?? null);
const resolution = computed(() => settings.value?.video.resolution ?? '720x1280');
const dirty = computed(
  () =>
    Boolean(draft.value) &&
    (JSON.stringify(draft.value) !== initialSnapshot ||
      JSON.stringify(settings.value?.earnings) !== initialEarningsSnapshot ||
      JSON.stringify(settings.value?.video.layout) !== initialLayoutSnapshot),
);

useUnsavedChanges(dirty, {
  message:
    'Du hast ungespeicherte Änderungen im Overlay-Studio. Möchtest du sie verwerfen und die Seite verlassen?',
});

const tabRefs = ref<Partial<Record<Section, HTMLButtonElement | null>>>({});
const activeTabAnnouncement = ref('');

function setTabRef(id: Section, el: unknown): void {
  tabRefs.value[id] = el instanceof HTMLButtonElement ? el : null;
}

function studioTabId(id: Section): string {
  return `studio-tab-${id}`;
}

function studioPanelId(id: Section): string {
  return `studio-panel-${id}`;
}

function selectSection(id: Section, options: { focus?: boolean; announce?: boolean } = {}): void {
  activeSection.value = id;
  if (options.announce !== false) {
    const label = SECTIONS.find((entry) => entry.id === id)?.label ?? id;
    activeTabAnnouncement.value = `Bereich ${label} ausgewählt`;
  }
  if (options.focus) {
    const target = tabRefs.value[id];
    target?.focus();
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
}

function onTabKeydown(event: KeyboardEvent): void {
  const currentIndex = SECTIONS.findIndex((entry) => entry.id === activeSection.value);
  if (currentIndex === -1) return;
  let nextIndex: number | null = null;
  if (event.key === 'ArrowRight') {
    nextIndex = (currentIndex + 1) % SECTIONS.length;
  } else if (event.key === 'ArrowLeft') {
    nextIndex = (currentIndex - 1 + SECTIONS.length) % SECTIONS.length;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = SECTIONS.length - 1;
  }
  if (nextIndex === null) return;
  event.preventDefault();
  const target = SECTIONS[nextIndex];
  if (target) selectSection(target.id, { focus: true, announce: true });
}

const activeConfig = computed<ChatOverlay | ClockOverlay | TextOverlay | VersionOverlay | null>(() => {
  if (activeSection.value === 'chat') return chat.value;
  if (activeSection.value === 'clock') return clock.value;
  if (activeSection.value === 'text') return text.value;
  if (activeSection.value === 'version') return versionOverlay.value;
  return null;
});

function geometryForSection(section: Section): OverlayGeometry | null {
  const [resW, resH] = resolution.value.split('x').map(Number) as [number, number];
  const broadcastMargin = Math.max(16, Math.round(Math.min(resW || 1280, resH || 720) * 0.022));
  if (section === 'status') {
    const c = chat.value;
    if (!c) return null;
    const base = Math.max(12, Math.min(48, c.font_size || 18));
    return {
      position: c.status_position ?? 'top-left',
      font_size: c.status_font_size && c.status_font_size > 0 ? c.status_font_size : Math.round(base * 0.72),
      offset_x: c.status_offset_x ?? 0,
      offset_y: c.status_offset_y ?? 0,
      margin: broadcastMargin,
    };
  }
  if (section === 'earnings_hud') {
    const c = chat.value;
    if (!c) return null;
    const base = Math.max(12, Math.min(48, c.font_size || 18));
    return {
      position: c.earnings_hud_position ?? 'top-right',
      font_size:
        c.earnings_hud_font_size && c.earnings_hud_font_size > 0
          ? c.earnings_hud_font_size
          : Math.round(base * 0.72),
      offset_x: c.earnings_hud_offset_x ?? 0,
      offset_y: c.earnings_hud_offset_y ?? 0,
      margin: broadcastMargin,
    };
  }
  if (section === 'music') {
    const c = chat.value;
    if (!c) return null;
    const base = Math.max(12, Math.min(48, c.font_size || 18));
    return {
      position: c.music_position ?? 'top-right',
      font_size:
        c.music_font_size && c.music_font_size > 0
          ? c.music_font_size
          : Math.round(base * 0.72),
      offset_x: c.music_offset_x ?? 0,
      offset_y: c.music_offset_y ?? 54,
      margin: broadcastMargin,
    };
  }
  if (section === 'queue') {
    const c = chat.value;
    if (!c) return null;
    const base = Math.max(12, Math.min(48, c.font_size || 18));
    return {
      position: c.queue_position ?? 'bottom-right',
      font_size: c.queue_font_size > 0 ? c.queue_font_size : Math.round(base * 0.72),
      offset_x: c.queue_offset_x,
      offset_y: c.queue_offset_y,
      margin: broadcastMargin,
      width: c.queue_width ?? 0,
    };
  }
  if (section === 'earnings') {
    const config = earnings.value;
    if (!config) return null;
    return {
      position: config.overlay_position,
      font_size: config.overlay_font_size,
      offset_x: config.overlay_offset_x,
      offset_y: config.overlay_offset_y,
      margin: config.overlay_margin,
    };
  }
  if (section === 'logo') {
    const config = logo.value;
    if (!config) return null;
    return {
      position: config.position,
      font_size: config.width,
      offset_x: config.offset_x,
      offset_y: config.offset_y,
      margin: config.margin,
      width: config.width,
    };
  }
  if (section === 'gift_alerts') {
    const config = giftAlerts.value;
    if (!config) return null;
    return {
      position: config.position,
      font_size: config.font_size,
      offset_x: config.offset_x,
      offset_y: config.offset_y,
      margin: config.margin,
      width: config.width,
    };
  }
  const config =
    section === 'chat'
      ? chat.value
      : section === 'clock'
        ? clock.value
        : section === 'text'
          ? text.value
          : section === 'version'
            ? versionOverlay.value
            : null;
  if (!config) return null;
  const [width, height] = resolution.value.split('x').map(Number) as [number, number];
  const isChat = section === 'chat' && 'panel_width' in config;
  const isBroadcast =
    isChat &&
    ((config as ChatOverlay).layout_mode === 'glass_minimal' ||
      (config as ChatOverlay).layout_mode === 'ultra_clean');
  const autoW = isChat
    ? isBroadcast && width >= height
      ? Math.max(200, Math.floor((width - (height * 9) / 16) / 2) - broadcastMargin * 2)
      : Math.round(width * (width >= height ? 0.6 : 0.92))
    : undefined;
  const autoH = isChat
    ? isBroadcast
      ? Math.round(height * (width >= height ? 0.68 : 0.38))
      : Math.round(height * 0.34)
    : undefined;
  return {
    position: config.position,
    font_size: config.font_size,
    offset_x: config.offset_x,
    offset_y: config.offset_y,
    margin: isBroadcast ? broadcastMargin : overlayMargin(config),
    width: isChat ? ((config as ChatOverlay).panel_width > 0 ? (config as ChatOverlay).panel_width : autoW) : undefined,
    height: isChat ? ((config as ChatOverlay).panel_height > 0 ? (config as ChatOverlay).panel_height : autoH) : undefined,
  };
}

const activeGeometry = computed<OverlayGeometry | null>(() => geometryForSection(activeSection.value));

const overlayLabel = computed(() => {
  const section = activeSection.value;
  if (section === 'logo') return `Logo · ${logo.value?.width ?? 0} px`;
  if (section === 'gift_alerts') return `Gift Alerts · ${giftAlerts.value?.font_size ?? 22} px`;
  if (section === 'earnings') return `Einnahmen-Text · ${earnings.value?.overlay_font_size ?? 0} px`;
  const geo = activeGeometry.value;
  if (!geo) return 'Overlay';
  const label = SECTIONS.find((entry) => entry.id === section)?.label ?? 'Overlay';
  return `${label} · ${geo.font_size} px`;
});

function groupOpen(section: Section, id: string, index: number): boolean {
  const value = groupState[`${section}:${id}`];
  return value === undefined ? !compact.value || index === 0 : value;
}

function setGroupOpen(section: Section, id: string, open: boolean): void {
  groupState[`${section}:${id}`] = open;
}

function commitDrag(): void {
  pushHistory();
  schedulePreview(true);
}

function togglePreviewCollapsed(value: boolean): void {
  previewCollapsed.value = value;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function overlayMargin(config: ChatOverlay | ClockOverlay | TextOverlay | VersionOverlay): number {
  return 'margin' in config ? config.margin : 32;
}

function boxStyleFor(section: Section, geometry: OverlayGeometry): Record<string, string> {
  const [width, height] = resolution.value.split('x').map(Number) as [number, number];
  const isLandscape = width >= height;
  const broadcastMargin = Math.max(16, Math.round(Math.min(width, height) * 0.022));
  const pillarW = isLandscape
    ? Math.max(200, Math.floor((width - (height * 9) / 16) / 2) - broadcastMargin * 2)
    : Math.round(width * 0.92);

  let boxWidth: number;
  let boxHeight: number;
  if (section === 'logo') {
    boxWidth = geometry.width ?? 120;
    boxHeight = boxWidth;
  } else if (section === 'chat') {
    boxWidth = geometry.width ?? pillarW;
    boxHeight = geometry.height ?? Math.round(height * 0.68);
  } else if (section === 'queue') {
    boxWidth = geometry.width && geometry.width > 0 ? geometry.width : pillarW;
    boxHeight = Math.max(46, Math.round(geometry.font_size * 3.1));
  } else if (section === 'status') {
    boxWidth = Math.min(width - 48, Math.max(220, Math.round(geometry.font_size * 18)));
    boxHeight = Math.max(28, Math.round(geometry.font_size * 2.1));
  } else if (section === 'earnings_hud') {
    boxWidth = Math.min(width - 48, Math.max(180, Math.round(geometry.font_size * 14)));
    boxHeight = Math.max(36, Math.round(geometry.font_size * 2.6));
  } else if (section === 'music') {
    boxWidth = Math.min(width - 48, Math.max(180, Math.round(geometry.font_size * 15)));
    boxHeight = Math.max(28, Math.round(geometry.font_size * 2.1));
  } else if (section === 'earnings') {
    const earningsLines = earnings.value
      ? Math.max(1, earnings.value.overlay_template.replace(/\r\n?/g, '\n').split('\n').length)
      : 1;
    boxWidth = Math.round(width * 0.45);
    boxHeight = Math.round(geometry.font_size * 1.8 * earningsLines);
  } else if (section === 'gift_alerts') {
    boxWidth = Math.max(200, Math.min(width - geometry.margin * 2, geometry.width ?? 440));
    boxHeight = Math.max(54, Math.round(geometry.font_size * 3.1));
  } else if (section === 'version' || section === 'clock') {
    boxWidth = Math.min(width - 48, Math.max(120, Math.round(geometry.font_size * 10)));
    boxHeight = Math.max(28, Math.round(geometry.font_size * 1.9));
  } else {
    boxWidth = Math.round(width * 0.35);
    boxHeight = Math.round(geometry.font_size * 1.8);
  }

  const baseX = geometry.position.endsWith('left')
    ? geometry.margin
    : width - boxWidth - geometry.margin;
  const baseY = geometry.position.startsWith('top')
    ? geometry.margin
    : height - boxHeight - geometry.margin;
  const x = Math.max(0, Math.min(width - boxWidth, baseX + geometry.offset_x));
  const y = Math.max(0, Math.min(height - boxHeight, baseY + geometry.offset_y));
  return {
    left: `${(x / width) * 100}%`,
    top: `${(y / height) * 100}%`,
    width: `${(boxWidth / width) * 100}%`,
    height: `${(boxHeight / height) * 100}%`,
  };
}

const stageBoxStyle = computed<Record<string, string>>((): Record<string, string> => {
  const geometry = activeGeometry.value;
  if (!geometry) return {};
  return boxStyleFor(activeSection.value, geometry);
});

const previewItems = computed<StudioPreviewItem[]>(() => {
  const items: StudioPreviewItem[] = [];
  const push = (sec: Section, enabled: boolean, labelText: string) => {
    if (!enabled) return;
    const geo = geometryForSection(sec);
    if (!geo) return;
    items.push({
      section: sec,
      label: labelText,
      geometry: geo,
      style: boxStyleFor(sec, geo),
    });
  };
  const c = chat.value;
  const isBroadcast = isBroadcastConfig(draft.value);
  push('status', Boolean(c?.enabled && isBroadcast && c.top_banner_enabled !== false), 'Status');
  push('chat', Boolean(c?.enabled && (!isBroadcast || c.chat_monitor_enabled !== false)), `Chat · ${c?.font_size ?? 18} px`);
  push('queue', Boolean(c?.enabled && c.queue_enabled), 'Queue');
  push('earnings_hud', Boolean(c?.enabled && isBroadcast && c.banner_show_stats !== false), 'Einnahmen-HUD');
  push('music', Boolean(c?.enabled && isBroadcast && c.music_overlay_enabled !== false), 'Musik');
  push('clock', Boolean(clock.value?.enabled), `Uhr · ${clock.value?.font_size ?? 28} px`);
  push('text', Boolean(text.value?.enabled), `Text · ${text.value?.font_size ?? 28} px`);
  push('logo', Boolean(logo.value?.enabled), `Logo · ${logo.value?.width ?? 120} px`);
  push('gift_alerts', Boolean(giftAlerts.value?.enabled), `Gift Alerts · ab ${giftAlerts.value?.min_coins ?? 1} Coins`);
  push('earnings', Boolean(earnings.value?.overlay_enabled), `Einnahmen-Text · ${earnings.value?.overlay_font_size ?? 24} px`);
  push('version', Boolean(versionOverlay.value?.enabled), `Version · ${versionOverlay.value?.font_size ?? 20} px`);
  return items;
});

function setVideoLayout(patch: Partial<VideoLayout>): void {
  const layout = videoLayout.value;
  if (!layout) return;
  Object.assign(layout, patch);
}

function resetVideoLayout(): void {
  setVideoLayout({ enabled: true, scale: 100, position_x: 50, position_y: 50 });
}

function setGeometry(patch: Partial<OverlayGeometry>): void {
  if (activeSection.value === 'status') {
    const c = chat.value;
    if (!c) return;
    if (patch.position !== undefined) c.status_position = patch.position;
    if (patch.offset_x !== undefined) c.status_offset_x = patch.offset_x;
    if (patch.offset_y !== undefined) c.status_offset_y = patch.offset_y;
    if (patch.font_size !== undefined) c.status_font_size = patch.font_size;
    return;
  }
  if (activeSection.value === 'earnings_hud') {
    const c = chat.value;
    if (!c) return;
    if (patch.position !== undefined) c.earnings_hud_position = patch.position;
    if (patch.offset_x !== undefined) c.earnings_hud_offset_x = patch.offset_x;
    if (patch.offset_y !== undefined) c.earnings_hud_offset_y = patch.offset_y;
    if (patch.font_size !== undefined) c.earnings_hud_font_size = patch.font_size;
    return;
  }
  if (activeSection.value === 'music') {
    const c = chat.value;
    if (!c) return;
    if (patch.position !== undefined) c.music_position = patch.position;
    if (patch.offset_x !== undefined) c.music_offset_x = patch.offset_x;
    if (patch.offset_y !== undefined) c.music_offset_y = patch.offset_y;
    if (patch.font_size !== undefined) c.music_font_size = patch.font_size;
    return;
  }
  if (activeSection.value === 'queue') {
    const c = chat.value;
    if (!c) return;
    if (patch.position !== undefined) c.queue_position = patch.position;
    if (patch.offset_x !== undefined) c.queue_offset_x = patch.offset_x;
    if (patch.offset_y !== undefined) c.queue_offset_y = patch.offset_y;
    if (patch.font_size !== undefined) c.queue_font_size = patch.font_size;
    if (patch.width !== undefined) c.queue_width = patch.width;
    return;
  }
  if (activeSection.value === 'earnings') {
    const config = earnings.value;
    if (!config) return;
    if (patch.position !== undefined) config.overlay_position = patch.position;
    if (patch.font_size !== undefined) config.overlay_font_size = patch.font_size;
    if (patch.offset_x !== undefined) config.overlay_offset_x = patch.offset_x;
    if (patch.offset_y !== undefined) config.overlay_offset_y = patch.offset_y;
    if (patch.margin !== undefined) config.overlay_margin = patch.margin;
    return;
  }
  if (activeSection.value === 'logo') {
    const config = logo.value;
    if (!config) return;
    if (patch.position !== undefined) config.position = patch.position;
    if (patch.offset_x !== undefined) config.offset_x = patch.offset_x;
    if (patch.offset_y !== undefined) config.offset_y = patch.offset_y;
    if (patch.font_size !== undefined) {
      config.width = Math.round(clamp(patch.font_size, 32, 1024));
    }
    return;
  }
  if (activeSection.value === 'gift_alerts') {
    const config = giftAlerts.value;
    if (!config) return;
    if (patch.position !== undefined) config.position = patch.position;
    if (patch.offset_x !== undefined) config.offset_x = patch.offset_x;
    if (patch.offset_y !== undefined) config.offset_y = patch.offset_y;
    if (patch.font_size !== undefined) config.font_size = patch.font_size;
    if (patch.margin !== undefined) config.margin = patch.margin;
    if (patch.width !== undefined) config.width = Math.round(clamp(patch.width, 200, 1400));
    return;
  }
  const config = activeConfig.value as ChatOverlay | ClockOverlay | TextOverlay | null;
  if (!config) return;
  if (patch.position !== undefined) config.position = patch.position;
  if (patch.font_size !== undefined) config.font_size = patch.font_size;
  if (patch.offset_x !== undefined) config.offset_x = patch.offset_x;
  if (patch.offset_y !== undefined) config.offset_y = patch.offset_y;
  if (patch.margin !== undefined && 'margin' in config) config.margin = patch.margin;
  if (patch.width !== undefined && 'panel_width' in config) {
    config.panel_width = patch.width;
  }
  if (patch.height !== undefined && 'panel_height' in config) {
    config.panel_height = patch.height;
  }
}

function isBroadcastConfig(
  overlays: StreamerOverlays | null | undefined,
): boolean {
  const c = overlays?.chat;
  return Boolean(
    c?.enabled &&
      c.engine === 'canvas' &&
      (c.layout_mode === 'glass_minimal' || c.layout_mode === 'ultra_clean'),
  );
}

const isLiveCanvasSave = computed(() => {
  if (!settingsBaseline.value || !draft.value || !settings.value) return false;
  return (
    settingsBaseline.value.overlays.chat.render_fps === draft.value.chat.render_fps &&
    JSON.stringify(settingsBaseline.value.video.layout) ===
      JSON.stringify(settings.value.video.layout)
  );
});

function applyQuickMode(mode: 'glass_minimal' | 'ultra_clean' | 'standard'): void {
  if (!draft.value) return;
  draft.value.chat.enabled = true;
  draft.value.chat.engine = 'canvas';
  draft.value.chat.layout_mode = mode;
  pushHistory();
  schedulePreview(true);
}

function resetHistory(): void {
  const snapshot = draft.value ? JSON.stringify(draft.value) : '';
  history.value = snapshot ? [snapshot] : [];
  historyIndex.value = snapshot ? 0 : -1;
}

function pushHistory(): void {
  if (!draft.value) return;
  const snapshot = JSON.stringify(draft.value);
  if (history.value[historyIndex.value] === snapshot) return;
  history.value = [...history.value.slice(0, historyIndex.value + 1), snapshot].slice(-60);
  historyIndex.value = history.value.length - 1;
}

function scheduleHistory(): void {
  if (historyTimer !== null) window.clearTimeout(historyTimer);
  historyTimer = window.setTimeout(() => {
    historyTimer = null;
    pushHistory();
  }, 450);
}

function undo(): void {
  if (!canUndo.value) return;
  historyIndex.value -= 1;
  draft.value = clone(JSON.parse(history.value[historyIndex.value]!) as StreamerOverlays);
  schedulePreview(true);
}

function redo(): void {
  if (!canRedo.value) return;
  historyIndex.value += 1;
  draft.value = clone(JSON.parse(history.value[historyIndex.value]!) as StreamerOverlays);
  schedulePreview(true);
}

function exportPreset(): void {
  if (!draft.value) return;
  const blob = new Blob([JSON.stringify(draft.value, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `relay-overlays-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importFile(file: File): Promise<void> {
  try {
    const parsed = JSON.parse(await file.text()) as Partial<StreamerOverlays>;
    if (!parsed || typeof parsed !== 'object' || !parsed.chat || !parsed.clock || !parsed.text) {
      throw new Error('Das JSON enthält keine vollständige Overlay-Konfiguration.');
    }
    draft.value = normalizeOverlays(parsed as StreamerOverlays);
    pushHistory();
    schedulePreview(true);
    pushToast('Preset geladen – noch nicht gespeichert.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function defaultLogo(): StreamerOverlays['logo'] {
  return (
    settings.value?.overlays.logo ?? {
      enabled: false,
      position: 'top-left',
      width: 160,
      opacity: 1,
      margin: 32,
      offset_x: 0,
      offset_y: 0,
    }
  );
}

function defaultVersion(): NonNullable<StreamerOverlays['version']> {
  return (
    settings.value?.overlays.version ?? {
      enabled: false,
      position: 'bottom-right',
      prefix: 'RELAY v',
      show_update_hint: false,
      update_hint: 'Update verfügbar',
      font_size: 16,
      font_color: 'white@0.75',
      box_color: 'black@0.35',
      show_box: true,
      margin: 24,
      offset_x: 0,
      offset_y: 0,
    }
  );
}

function defaultCrt(): NonNullable<StreamerOverlays['crt']> {
  return (
    settings.value?.overlays.crt ?? {
      enabled: false,
      preset: 'nvg_green',
      gain: 1.6,
      gamma: 0.7,
      scanlines: 0.35,
      vignette: 0.45,
      grain: 0.1,
      osd: true,
    }
  );
}

function defaultGiftAlerts(): GiftAlertOverlay {
  return (
    settings.value?.overlays.gift_alerts ?? {
      enabled: false,
      min_coins: 1,
      duration_ms: 4500,
      combo_window_ms: 3000,
      position: 'top-right',
      offset_x: 0,
      offset_y: 80,
      width: 440,
      font_size: 22,
      margin: 32,
      bg_color: 'rgba(15,23,42,0.92)',
      border_color: 'rgba(59,130,246,0.7)',
      accent_color: '#f59e0b',
      text_color: '#ffffff',
      glow_color: '#3b82f6@0.55',
      show_icon: true,
      match_all_streamers: false,
      animation: 'slide_up',
      template: '{{user}} · {{count}}× {{gift}} (+{{coins}} Coins)',
      soundboard_sound_id: '',
    }
  );
}

function normalizeOverlays(value: StreamerOverlays): StreamerOverlays {
  const result = clone(value);
  result.logo ??= clone(defaultLogo());
  result.version ??= clone(defaultVersion());
  result.crt ??= clone(defaultCrt());
  result.gift_alerts ??= clone(defaultGiftAlerts());
  result.layers ??= [];
  for (const key of ['chat', 'clock', 'text', 'logo', 'version'] as const) {
    result[key]!.offset_x ??= 0;
    result[key]!.offset_y ??= 0;
  }
  return result;
}

function overlaysInput(): StreamerOverlaysInput {
  const current = draft.value!;
  const chatClone = clone(current.chat);
  delete (chatClone as Partial<ChatOverlay>).api_key_set;
  return {
    chat: chatClone,
    clock: clone(current.clock),
    text: clone(current.text),
    logo: clone(current.logo),
    version: clone(current.version ?? defaultVersion()),
    crt: clone(current.crt ?? defaultCrt()),
    gift_alerts: clone(current.gift_alerts ?? defaultGiftAlerts()),
    layers: clone(current.layers ?? []),
  };
}

function earningsInput(): SettingsUpdate['earnings'] {
  const current = clone(settings.value!.earnings);
  delete (current as Partial<typeof current>).api_key_set;
  return current as SettingsUpdate['earnings'];
}

function videoInput(): SettingsUpdate['video'] {
  return clone(settings.value!.video);
}

async function renderPreview(): Promise<void> {
  if (!draft.value) return;
  previewController?.abort();
  const controller = new AbortController();
  previewController = controller;
  try {
    const blob = await api.overlays.studioPreview(
      {
        overlays: overlaysInput(),
        earnings: earningsInput(),
        video_layout: videoLayout.value ?? undefined,
        video_aspect: previewAspect.value,
        sample: sample.value,
        max_dimension: 720,
      },
      controller.signal,
    );
    if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = URL.createObjectURL(blob);
    previewUrl.value = previewObjectUrl;
    previewError.value = '';
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
    previewError.value = errorMessage(error);
  } finally {
  }
}

function schedulePreview(immediate = false): void {
  if (previewTimer !== null) window.clearTimeout(previewTimer);
  previewTimer = window.setTimeout(() => {
    previewTimer = null;
    void renderPreview();
  }, immediate ? 0 : 220);
}

function resetDraft(): void {
  const baseline = settingsBaseline.value;
  if (!baseline) return;
  settings.value = clone(baseline);
  draft.value = normalizeOverlays(baseline.overlays);
  initialSnapshot = JSON.stringify(draft.value);
  initialEarningsSnapshot = JSON.stringify(baseline.earnings);
  initialLayoutSnapshot = JSON.stringify(baseline.video.layout);
  resetHistory();
  pushToast('Änderungen verworfen.', 'info');
  schedulePreview(true);
}

function setPosition(position: OverlayPosition): void {
  if (!activeGeometry.value) return;
  setGeometry({ position, offset_x: 0, offset_y: 0 });
}

async function save(): Promise<void> {
  if (!draft.value) return;
  saving.value = true;
  try {
    const saved = await api.settings.update({
      overlays: overlaysInput(),
      earnings: earningsInput(),
      video: videoInput(),
    });
    settings.value = saved;
    settingsBaseline.value = clone(saved);
    draft.value = normalizeOverlays(saved.overlays);
    initialSnapshot = JSON.stringify(draft.value);
    initialEarningsSnapshot = JSON.stringify(saved.earnings);
    initialLayoutSnapshot = JSON.stringify(saved.video.layout);
    resetHistory();
    await refreshStatus();
    void refreshLayerStats();
    pushToast('Globale Overlay- und Video-Einstellungen gespeichert.', 'success');
    schedulePreview(true);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    saving.value = false;
  }
}

async function sendTest(): Promise<void> {
  if (!chatTest.text.trim()) return;
  sendingTest.value = true;
  try {
    await api.chat.test(chatTest.username.trim() || 'Testuser', chatTest.text.trim());
    await refreshStatus();
    schedulePreview(true);
    pushToast('Testnachricht an den aktiven Stream gesendet.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    sendingTest.value = false;
  }
}

async function sendTestGiftAlert(): Promise<void> {
  sendingGiftTest.value = true;
  try {
    await api.overlays.testGiftAlert();
    pushToast('Test-Gift-Alert an den aktiven Stream gesendet.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    sendingGiftTest.value = false;
  }
}

watch(
  draft,
  () => {
    schedulePreview();
    scheduleHistory();
  },
  { deep: true },
);
watch(
  () => settings.value?.earnings,
  () => schedulePreview(),
  { deep: true },
);
watch(
  () => settings.value?.video.layout,
  () => schedulePreview(),
  { deep: true },
);
watch(
  () => store.overlayMedia?.entries,
  () => schedulePreview(true),
  { deep: true },
);
watch(previewAspect, () => schedulePreview(true));
watch(sample, () => schedulePreview(true));

watch(compact, (isCompact) => {
  if (!isCompact) positioning.value = false;
});

watch(
  positioning,
  (active) => {
    document.body.classList.toggle('studio-positioning', active);
  },
  { immediate: true },
);

async function loadScenes(): Promise<void> {
  try {
    const res = await api.scenes.list();
    scenes.value = res.scenes;
    activeSceneId.value = res.active_scene_id;
    if (!selectedSceneId.value || !res.scenes.some((s) => s.id === selectedSceneId.value)) {
      selectedSceneId.value = res.active_scene_id ?? res.scenes[0]?.id ?? '';
    }
  } catch {
    /* scene list is optional if endpoint unavailable */
  }
}

async function createScene(): Promise<void> {
  const name = newSceneName.value.trim();
  if (!name) return;
  sceneBusy.value = true;
  try {
    if (dirty.value) await save();
    const res = await api.scenes.create({ name });
    newSceneName.value = '';
    await loadScenes();
    selectedSceneId.value = res.scene.id;
    pushToast(`Szene „${res.scene.name}“ gespeichert.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    sceneBusy.value = false;
  }
}

async function activateScene(id: string): Promise<void> {
  if (!id) return;
  sceneBusy.value = true;
  try {
    const res = await api.scenes.activate(id);
    activeSceneId.value = res.scene.id;
    selectedSceneId.value = res.scene.id;
    settings.value = await api.settings.get();
    settingsBaseline.value = clone(settings.value);
    draft.value = normalizeOverlays(settings.value.overlays);
    initialSnapshot = JSON.stringify(draft.value);
    initialEarningsSnapshot = JSON.stringify(settings.value.earnings);
    initialLayoutSnapshot = JSON.stringify(settings.value.video.layout);
    resetHistory();
    await refreshStatus();
    schedulePreview(true);
    pushToast(`Szene „${res.scene.name}“ aktiviert.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    sceneBusy.value = false;
  }
}

async function overwriteSelectedScene(): Promise<void> {
  const id = selectedSceneId.value;
  if (!id) return;
  sceneBusy.value = true;
  try {
    if (dirty.value) await save();
    await api.scenes.update(id, { capture_current: true });
    await loadScenes();
    pushToast('Szene mit aktuellem Stand überschrieben.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    sceneBusy.value = false;
  }
}

async function removeSelectedScene(): Promise<void> {
  const scene = scenes.value.find((s) => s.id === selectedSceneId.value);
  if (!scene) return;
  const ok = await confirmAction(`Szene „${scene.name}“ löschen?`, {
    title: 'Szene löschen',
    confirmLabel: 'Löschen',
    tone: 'danger',
  });
  if (!ok) return;
  sceneBusy.value = true;
  try {
    await api.scenes.remove(scene.id);
    selectedSceneId.value = '';
    await loadScenes();
    pushToast(`Szene „${scene.name}“ gelöscht.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    sceneBusy.value = false;
  }
}

function onStudioKeydown(event: KeyboardEvent): void {
  const tag = (event.target as HTMLElement | null)?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  const mod = event.ctrlKey || event.metaKey;
  if (!mod) return;
  if (event.key.toLowerCase() === 'z' && !event.shiftKey) {
    event.preventDefault();
    undo();
  } else if (event.key.toLowerCase() === 'y' || (event.key.toLowerCase() === 'z' && event.shiftKey)) {
    event.preventDefault();
    redo();
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onStudioKeydown);
  loading.value = true;
  try {
    await refreshStatus().catch(() => undefined);
    const [, loadedSettings] = await Promise.all([
      loadScenes(),
      api.settings.get(),
      refreshLayerStats(),
    ]);
    settings.value = loadedSettings;
    settingsBaseline.value = clone(settings.value);
    draft.value = normalizeOverlays(settings.value.overlays);
    if (!selectedLayerId.value && (draft.value.layers?.length ?? 0) > 0) {
      selectedLayerId.value = draft.value.layers![0]!.id;
    }
    initialSnapshot = JSON.stringify(draft.value);
    initialEarningsSnapshot = JSON.stringify(settings.value.earnings);
    initialLayoutSnapshot = JSON.stringify(settings.value.video.layout);
    resetHistory();
    schedulePreview(true);
  } catch (error) {
    loadError.value = errorMessage(error);
  } finally {
    loading.value = false;
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onStudioKeydown);
  if (previewTimer !== null) window.clearTimeout(previewTimer);
  if (historyTimer !== null) window.clearTimeout(historyTimer);
  document.body.classList.remove('studio-positioning');
  previewController?.abort();
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
});
</script>

<template>
  <div class="page overlay-studio-page" :class="{ 'is-positioning': positioning }">
    <div class="page-head">
      <div>
        <h1>Overlay-Studio</h1>
      </div>
      <div class="page-actions studio-page-actions">
        <span class="badge tone-info">Global</span>
        <span v-if="dirty" class="badge tone-warning">Ungespeichert</span>
        <span
          v-if="dirty"
          class="badge"
          :class="isLiveCanvasSave ? 'tone-success' : 'tone-info'"
        >
          {{ isLiveCanvasSave ? 'Live ohne Sink-Neustart' : 'Speichern: kurzer Sink-Neustart' }}
        </span>
        <button type="button" class="btn btn-ghost" :disabled="!dirty || saving" @click="resetDraft">
          Verwerfen
        </button>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!draft || !dirty || saving"
          @click="save"
        >
          <span v-if="saving" class="spinner" aria-hidden="true"></span>
          Speichern
        </button>
      </div>
    </div>

    <div v-if="loading" class="card empty">
      <span class="spinner spinner-lg" aria-hidden="true"></span>
      <p>Overlay-Studio wird geladen…</p>
    </div>

    <div v-else-if="loadError" class="alert alert-error" role="alert">{{ loadError }}</div>

    <template v-else-if="draft">
      <section class="card" style="padding: 12px 14px; margin-bottom: 12px">
        <div style="display: flex; flex-wrap: wrap; gap: 8px; align-items: flex-end">
          <div class="field" style="flex: 1 1 180px; margin: 0">
            <label for="studio-scene-select">Gespeicherte Szene</label>
            <select id="studio-scene-select" v-model="selectedSceneId" :disabled="sceneBusy || scenes.length === 0">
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
              :class="draft.chat.layout_mode === 'glass_minimal' ? 'btn-primary' : 'btn-ghost'"
              @click="applyQuickMode('glass_minimal')"
            >
              Glass Minimal
            </button>
            <button
              type="button"
              class="btn btn-sm"
              :class="draft.chat.layout_mode === 'ultra_clean' ? 'btn-primary' : 'btn-ghost'"
              @click="applyQuickMode('ultra_clean')"
            >
              Ultra Clean
            </button>
            <button
              type="button"
              class="btn btn-sm"
              :class="draft.chat.layout_mode === 'standard' ? 'btn-primary' : 'btn-ghost'"
              @click="applyQuickMode('standard')"
            >
              Standard
            </button>
          </div>
          <div style="display: flex; flex-wrap: wrap; gap: 6px">
            <button
              type="button"
              class="btn btn-primary btn-sm"
              :disabled="sceneBusy || !selectedSceneId"
              @click="activateScene(selectedSceneId)"
            >
              Aktivieren
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="sceneBusy || !selectedSceneId"
              @click="overwriteSelectedScene"
            >
              Überschreiben
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="sceneBusy || !selectedSceneId"
              @click="removeSelectedScene"
            >
              Löschen
            </button>
          </div>
          <form style="display: flex; flex: 1 1 220px; gap: 6px; align-items: flex-end" @submit.prevent="createScene">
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

      <div class="overlay-studio-layout">
      <OverlayStudioPreview
        :image-url="previewUrl"
        :error="previewError"
        :resolution="resolution"
        :section="activeSection"
        :geometry="activeGeometry"
        :overlay-label="overlayLabel"
        :overlay-style="stageBoxStyle"
        :items="previewItems"
        :video-layout="videoLayout"
        :preview-aspect="previewAspect"
        :media-entries="store.overlayMedia?.entries ?? []"
        :selected-media-id="selectedMediaId"
        :custom-layers="draft.layers ?? []"
        :selected-layer-id="selectedLayerId"
        :selected-layer-ids="selectedLayerIds"
        :messages="chatStatus?.messages ?? 0"
        :canvas-active="chatStatus?.canvas_active ?? false"
        :can-undo="canUndo"
        :can-redo="canRedo"
        :compact="compact"
        :collapsed="previewCollapsed"
        @update:collapsed="togglePreviewCollapsed"
        v-model:sample="sample"
        v-model:positioning="positioning"
        @select-section="selectSection($event, { focus: false, announce: true })"
        @overlay-patch="setGeometry"
        @video-patch="setVideoLayout"
        @media-patch="onMediaPatch"
        @select-media="selectMediaItem"
        @layer-patch="onLayerPatch"
        @select-layer="selectLayer"
        @position="setPosition"
        @undo="undo"
        @redo="redo"
        @export="exportPreset"
        @import="importFile"
        @commit="commitDrag"
      />

      <StudioLayerOverview
        :draft="draft"
        :earnings="earnings"
        :video-layout="videoLayout"
        :media-entries="store.overlayMedia?.entries ?? []"
        :active-section="activeSection"
        :selected-layer-id="selectedLayerId"
        :selected-layer-ids="selectedLayerIds"
        :layer-stats="layerStats"
        @select-section="selectSection($event, { focus: false, announce: true })"
        @select-layer="selectLayer"
        @add-kind="addLayerKind"
        @duplicate="duplicateLayer"
        @remove="removeLayer"
        @move-z="moveLayerZ"
        @toggle-core-module="toggleCoreModule"
        @promote-core-module="promoteCoreModule"
      />

      <section class="card overlay-settings-card">
        <div
          class="studio-tabs"
          role="tablist"
          aria-label="Overlay-Bereich"
          @keydown="onTabKeydown"
        >
          <button
            v-for="section in SECTIONS"
            :id="studioTabId(section.id)"
            :key="section.id"
            :ref="(el) => setTabRef(section.id, el)"
            type="button"
            role="tab"
            class="studio-tab"
            :class="{ 'is-active': activeSection === section.id }"
            :aria-selected="activeSection === section.id"
            :aria-controls="studioPanelId(section.id)"
            :tabindex="activeSection === section.id ? 0 : -1"
            @click="selectSection(section.id, { focus: false, announce: true })"
          >
            {{ section.label }}
            <span
              v-if="
                (section.id === 'video' && videoLayout?.enabled) ||
                (section.id === 'layers' && (draft.layers ?? []).some((l) => l.enabled)) ||
                (section.id === 'status' && chat?.enabled && chat.top_banner_enabled !== false) ||
                (section.id === 'chat' && chat?.enabled && chat.chat_monitor_enabled !== false) ||
                (section.id === 'queue' && chat?.enabled && chat.queue_enabled) ||
                (section.id === 'earnings_hud' && chat?.enabled && chat.banner_show_stats !== false) ||
                (section.id === 'music' && chat?.enabled && chat.music_overlay_enabled !== false) ||
                (section.id === 'clock' && clock?.enabled) ||
                (section.id === 'text' && text?.enabled) ||
                (section.id === 'logo' && logo?.enabled) ||
                (section.id === 'crt' && crtOverlay?.enabled) ||
                (section.id === 'earnings' && earnings?.overlay_enabled) ||
                (section.id === 'version' && versionOverlay?.enabled)
              "
              class="studio-tab-dot"
              aria-hidden="true"
            ></span>
          </button>
        </div>
        <span class="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {{ activeTabAnnouncement }}
        </span>

        <StudioVideoTab
          v-if="activeSection === 'video' && videoLayout"
          :video-layout="videoLayout"
          :preview-aspect="previewAspect"
          :preview-aspects="PREVIEW_ASPECTS"
          :panel-id="studioPanelId('video')"
          :tab-id="studioTabId('video')"
          @update:preview-aspect="previewAspect = $event"
          @reset="resetVideoLayout"
        />

        <StudioLayersTab
          v-else-if="activeSection === 'layers'"
          v-model:selected-media-id="selectedMediaId"
          :layers="draft.layers ?? []"
          :selected-id="selectedLayerId"
          :selected-ids="selectedLayerIds"
          :layer-stats="layerStats"
          :panel-id="studioPanelId('layers')"
          :tab-id="studioTabId('layers')"
          :group-open="groupOpen"
          @set-group-open="setGroupOpen"
          @add-kind="addLayerKind"
          @add-template="addLayerFromTemplate"
          @consolidate-media="consolidateMediaLayers"
          @align-selected="alignSelectedLayers"
          @export-pack="exportLayerPack"
          @import-pack="importLayerPack"
        />

        <StudioHudTab
          v-else-if="
            (activeSection === 'status' ||
              activeSection === 'queue' ||
              activeSection === 'earnings_hud' ||
              activeSection === 'music') &&
            chat
          "
          :section="activeSection"
          :chat="chat"
          :panel-id="studioPanelId(activeSection)"
          :tab-id="studioTabId(activeSection)"
          :group-open="groupOpen"
          @set-group-open="setGroupOpen"
        />

        <StudioChatTab
          v-else-if="activeSection === 'chat' && chat"
          :chat="chat"
          :chat-test="chatTest"
          :positions="POSITIONS"
          :sending-test="sendingTest"
          :panel-id="studioPanelId('chat')"
          :tab-id="studioTabId('chat')"
          :group-open="groupOpen"
          @set-group-open="setGroupOpen"
          @send-test="sendTest"
        />

        <StudioClockTab
          v-else-if="activeSection === 'clock' && clock"
          :clock="clock"
          :positions="POSITIONS"
          :panel-id="studioPanelId('clock')"
          :tab-id="studioTabId('clock')"
        />

        <StudioTextTab
          v-else-if="activeSection === 'text' && text"
          :text="text"
          :positions="POSITIONS"
          :panel-id="studioPanelId('text')"
          :tab-id="studioTabId('text')"
          :group-open="groupOpen"
          @set-group-open="setGroupOpen"
        />

        <StudioLogoTab
          v-else-if="activeSection === 'logo' && logo"
          :logo="logo"
          :positions="POSITIONS"
          :panel-id="studioPanelId('logo')"
          :tab-id="studioTabId('logo')"
        />

        <StudioCrtTab
          v-else-if="activeSection === 'crt' && crtOverlay"
          :crt="crtOverlay"
          :panel-id="studioPanelId('crt')"
          :tab-id="studioTabId('crt')"
        />

        <StudioGiftAlertsTab
          v-else-if="activeSection === 'gift_alerts' && giftAlerts"
          :gift-alerts="giftAlerts"
          :positions="POSITIONS"
          :sounds="store.soundboard?.sounds ?? []"
          :sending-test="sendingGiftTest"
          :panel-id="studioPanelId('gift_alerts')"
          :tab-id="studioTabId('gift_alerts')"
          :group-open="groupOpen"
          @set-group-open="setGroupOpen"
          @send-test="sendTestGiftAlert"
        />

        <StudioEarningsTab
          v-else-if="activeSection === 'earnings' && earnings"
          :earnings="earnings"
          :positions="POSITIONS"
          :panel-id="studioPanelId('earnings')"
          :tab-id="studioTabId('earnings')"
          :group-open="groupOpen"
          @set-group-open="setGroupOpen"
        />

        <StudioVersionTab
          v-else-if="activeSection === 'version' && versionOverlay"
          :version-overlay="versionOverlay"
          :positions="POSITIONS"
          :panel-id="studioPanelId('version')"
          :tab-id="studioTabId('version')"
        />
      </section>
    </div>
    </template>

    <div v-if="draft && dirty" class="studio-savebar" role="region" aria-label="Ungespeicherte Änderungen">
      <span class="studio-savebar-label"><span class="dot" aria-hidden="true"></span>Ungespeichert</span>
      <button
        type="button"
        class="btn btn-ghost btn-sm"
        :disabled="saving"
        @click="resetDraft"
      >
        Verwerfen
      </button>
      <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="save">
        <span v-if="saving" class="spinner" aria-hidden="true"></span>
        Speichern
      </button>
    </div>
  </div>
</template>
