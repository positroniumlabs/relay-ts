<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { OverlayLayer } from '@/src/api/types';
import { POSITIONS } from '@/src/overlay-studio';
import type {
  OverlayPosition,
  Section,
} from '@/src/overlay-studio';
import { useMediaQuery } from '@/src/composables/useMediaQuery';

const props = defineProps<{
  imageUrl: string;
  error: string;
  resolution: string;
  section: Section;
  customLayers?: OverlayLayer[];
  selectedLayerId?: string | null;
  selectedLayerIds?: string[];
  sample: boolean;
  messages: number;
  canvasActive: boolean;
  canUndo: boolean;
  canRedo: boolean;
  positioning: boolean;
  compact: boolean;
  collapsed: boolean;
}>();

const emit = defineEmits<{
  'update:sample': [value: boolean];
  'update:positioning': [value: boolean];
  'update:collapsed': [value: boolean];
  'select-section': [section: Section];
  'layer-patch': [id: string, patch: Partial<OverlayLayer>, commit: boolean];
  'select-layer': [id: string, multi: boolean];
  position: [position: OverlayPosition];
  undo: [];
  redo: [];
  export: [];
  import: [file: File];
}>();

const stageRef = ref<HTMLDivElement | null>(null);
const canvasRef = ref<HTMLDivElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const showGuides = ref(true);
const canvasWidth = ref(0);
const canvasHeight = ref(0);
const coarsePointer = useMediaQuery('(pointer: coarse)');

let observer: ResizeObserver | null = null;

interface DragState {
  mode: 'move' | 'resize';
  pointerId: number;
  startX: number;
  startY: number;
  baseX: number;
  baseY: number;
  baseWidth: number;
  baseHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  layerId: string;
}

const activeAnchorLayer = computed(() => {
  if (props.section !== 'layers' || !props.selectedLayerId) return null;
  const layer = (props.customLayers ?? []).find((l) => l.id === props.selectedLayerId) ?? null;
  if (!layer || layer.locked || isAutoVideoFrame(layer)) return null;
  return layer;
});

const hasAnchorTarget = computed(() => Boolean(activeAnchorLayer.value));

const activeAnchorPosition = computed<OverlayPosition | null>(() => {
  const layer = activeAnchorLayer.value;
  if (!layer) return null;
  const cx = layer.x + layer.width / 2;
  const cy = layer.y + layer.height / 2;
  return `${cy >= 50 ? 'bottom' : 'top'}-${cx >= 50 ? 'right' : 'left'}` as OverlayPosition;
});

const layerLivePos = ref<Record<string, { x: number; y: number; width: number; height: number }>>({});
const snapLineX = ref<number | null>(null);
const snapLineY = ref<number | null>(null);

const visibleCustomLayers = computed(() =>
  [...(props.customLayers ?? [])]
    .filter((layer) => layer.enabled || props.selectedLayerId === layer.id)
    .sort((a, b) => a.z_index - b.z_index),
);

function isAutoVideoFrame(layer: OverlayLayer): boolean {
  return layer.kind === 'video_frame' && layer.frame_follow_video !== false;
}

function layerBoxStyle(layer: OverlayLayer): Record<string, string> {
  if (isAutoVideoFrame(layer)) {
    const [resW, resH] = resolutionSize();
    const pad = layer.frame_padding ?? 0;
    const left = Math.max(0, -pad);
    const top = Math.max(0, -pad);
    const right = Math.min(resW, resW + pad);
    const bottom = Math.min(resH, resH + pad);
    return {
      left: `${(left / resW) * 100}%`,
      top: `${(top / resH) * 100}%`,
      width: `${(Math.max(24, right - left) / resW) * 100}%`,
      height: `${(Math.max(24, bottom - top) / resH) * 100}%`,
    };
  }
  const live = layerLivePos.value[layer.id];
  return {
    left: `${live ? live.x : layer.x}%`,
    top: `${live ? live.y : layer.y}%`,
    width: `${live ? live.width : layer.width}%`,
    height: `${live ? live.height : layer.height}%`,
  };
}

function snapCoordinate(
  pos: number,
  size: number,
  candidates: number[],
): { snapped: number; guide: number | null } {
  const threshold = 1.25;
  const edges = [
    { offset: 0, target: pos },
    { offset: size / 2, target: pos + size / 2 },
    { offset: size, target: pos + size },
  ];
  let bestDelta = threshold + 1;
  let bestResult: { snapped: number; guide: number | null } = { snapped: pos, guide: null };
  for (const cand of candidates) {
    for (const edge of edges) {
      const delta = Math.abs(edge.target - cand);
      if (delta < bestDelta) {
        bestDelta = delta;
        bestResult = {
          snapped: Math.round(clamp(cand - edge.offset, 0, Math.max(0, 100 - size)) * 10) / 10,
          guide: cand,
        };
      }
    }
  }
  return bestResult;
}

function startLayerDrag(
  event: PointerEvent,
  mode: 'move' | 'resize',
  layer: OverlayLayer,
): void {
  if (canvasWidth.value === 0) return;
  emit('select-layer', layer.id, event.shiftKey);
  if (props.section !== 'layers') emit('select-section', 'layers');
  if (layer.locked || isAutoVideoFrame(layer)) return;
  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);

  drag = {
    mode,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    baseX: layer.x,
    baseY: layer.y,
    baseWidth: layer.width,
    baseHeight: layer.height,
    canvasWidth: canvasWidth.value,
    canvasHeight: canvasHeight.value,
    layerId: layer.id,
  };
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
}

function nudgeLayer(layer: OverlayLayer, dxPct: number, dyPct: number): void {
  if (layer.locked || isAutoVideoFrame(layer)) return;
  emit(
    'layer-patch',
    layer.id,
    {
      x: Math.round(clamp(layer.x + dxPct, 0, Math.max(0, 100 - layer.width)) * 10) / 10,
      y: Math.round(clamp(layer.y + dyPct, 0, Math.max(0, 100 - layer.height)) * 10) / 10,
    },
    true,
  );
}

let drag: DragState | null = null;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolutionSize(): [number, number] {
  return props.resolution.split('x').map(Number) as [number, number];
}

function fitCanvas(availableWidth: number, availableHeight: number): void {
  const [width, height] = resolutionSize();
  if (!width || !height || availableWidth <= 0) return;
  const ratio = width / height;
  let canvasW = availableWidth;
  let canvasH = canvasW / ratio;
  if (availableHeight > 0 && canvasH > availableHeight) {
    canvasH = availableHeight;
    canvasW = canvasH * ratio;
  }
  canvasWidth.value = Math.max(1, Math.floor(canvasW));
  canvasHeight.value = Math.max(1, Math.floor(canvasH));
}

function measureStage(): void {
  const stage = stageRef.value;
  if (!stage) return;
  const style = getComputedStyle(stage);
  const width = stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const rawHeight = stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  const viewportCap = Math.max(460, window.innerHeight - 280);
  const height = rawHeight > 0 ? Math.min(rawHeight, viewportCap) : viewportCap;
  fitCanvas(width, height);
}

function onDragMove(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const dxPct = ((event.clientX - drag.startX) / drag.canvasWidth) * 100;
  const dyPct = ((event.clientY - drag.startY) / drag.canvasHeight) * 100;
  if (drag.mode === 'move') {
    let nextX = Math.round(clamp(drag.baseX + dxPct, 0, Math.max(0, 100 - drag.baseWidth)) * 10) / 10;
    let nextY = Math.round(clamp(drag.baseY + dyPct, 0, Math.max(0, 100 - drag.baseHeight)) * 10) / 10;
    if (showGuides.value) {
      const siblings = (props.customLayers ?? []).filter(
        (l) => l.enabled && l.id !== drag!.layerId,
      );
      const xCands = [4, 33.3, 50, 66.7, 96, ...siblings.flatMap((s) => [s.x, s.x + s.width / 2, s.x + s.width])];
      const yCands = [4, 33.3, 50, 66.7, 96, ...siblings.flatMap((s) => [s.y, s.y + s.height / 2, s.y + s.height])];
      const sx = snapCoordinate(nextX, drag.baseWidth, xCands);
      const sy = snapCoordinate(nextY, drag.baseHeight, yCands);
      nextX = sx.snapped;
      nextY = sy.snapped;
      snapLineX.value = sx.guide;
      snapLineY.value = sy.guide;
    } else {
      snapLineX.value = null;
      snapLineY.value = null;
    }
    layerLivePos.value = {
      ...layerLivePos.value,
      [drag.layerId]: { x: nextX, y: nextY, width: drag.baseWidth, height: drag.baseHeight },
    };
    emit('layer-patch', drag.layerId, { x: nextX, y: nextY }, false);
  } else {
    snapLineX.value = null;
    snapLineY.value = null;
    const nextW = Math.round(clamp(drag.baseWidth + dxPct, 4, 100 - drag.baseX) * 10) / 10;
    const nextH = Math.round(clamp(drag.baseHeight + dyPct, 3, 100 - drag.baseY) * 10) / 10;
    layerLivePos.value = {
      ...layerLivePos.value,
      [drag.layerId]: { x: drag.baseX, y: drag.baseY, width: nextW, height: nextH },
    };
    emit('layer-patch', drag.layerId, { width: nextW, height: nextH }, false);
  }
}

function endDrag(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const wasLayerId = drag.layerId;
  const layerSnap = layerLivePos.value[wasLayerId];
  drag = null;
  snapLineX.value = null;
  snapLineY.value = null;
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', endDrag);
  window.removeEventListener('pointercancel', endDrag);
  if (layerSnap) {
    const copy = { ...layerLivePos.value };
    delete copy[wasLayerId];
    layerLivePos.value = copy;
    emit(
      'layer-patch',
      wasLayerId,
      {
        x: layerSnap.x,
        y: layerSnap.y,
        width: layerSnap.width,
        height: layerSnap.height,
      },
      true,
    );
  }
}

function pickFile(): void {
  fileInput.value?.click();
}

function onFile(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) emit('import', file);
}

onMounted(() => {
  const stage = stageRef.value;
  if (!stage) return;
  observer = new ResizeObserver(() => measureStage());
  observer.observe(stage);
  measureStage();
});

watch(
  () => props.resolution,
  () => {
    measureStage();
  },
);

onBeforeUnmount(() => {
  observer?.disconnect();
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', endDrag);
  window.removeEventListener('pointercancel', endDrag);
});
</script>

<template>
  <section
    class="card overlay-preview-card"
    :class="{ 'is-positioning': positioning, 'is-collapsed': collapsed && !positioning }"
  >
    <div class="card-head">
      <div>
        <h2 class="card-title">Live-Vorschau</h2>
        <p class="card-sub mono">{{ resolution }}</p>
      </div>
      <div class="studio-preview-tools">
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="!canUndo"
          aria-label="Rückgängig"
          @click="emit('undo')"
        >
          ↶
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="!canRedo"
          aria-label="Wiederholen"
          @click="emit('redo')"
        >
          ↷
        </button>

        <div class="studio-tools-inline">
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :class="{ 'is-active': showGuides }"
            :aria-pressed="showGuides"
            @click="showGuides = !showGuides"
          >
            Hilfslinien
          </button>
          <button type="button" class="btn btn-ghost btn-sm" @click="emit('export')">
            Export
          </button>
          <button type="button" class="btn btn-ghost btn-sm" @click="pickFile">Import</button>
          <label class="checkbox">
            <input
              :checked="sample"
              type="checkbox"
              @change="emit('update:sample', ($event.target as HTMLInputElement).checked)"
            />
            Beispielnachrichten
          </label>
        </div>

        <details class="studio-tools-menu">
          <summary class="btn btn-ghost btn-sm studio-tools-trigger" aria-label="Werkzeuge">⋯</summary>
          <div class="studio-tools-panel">
            <button
              type="button"
              class="btn btn-ghost btn-sm"
              :class="{ 'is-active': showGuides }"
              :aria-pressed="showGuides"
              @click="showGuides = !showGuides"
            >
              Hilfslinien
            </button>
            <button type="button" class="btn btn-ghost btn-sm" @click="emit('export')">
              Export
            </button>
            <button type="button" class="btn btn-ghost btn-sm" @click="pickFile">Import</button>
            <label class="checkbox">
              <input
                :checked="sample"
                type="checkbox"
                @change="emit('update:sample', ($event.target as HTMLInputElement).checked)"
              />
              Beispielnachrichten
            </label>
          </div>
        </details>

        <button
          v-if="compact && !positioning"
          type="button"
          class="btn btn-ghost btn-sm studio-collapse-btn"
          :aria-expanded="!collapsed"
          :aria-label="collapsed ? 'Vorschau ausklappen' : 'Vorschau einklappen'"
          @click="emit('update:collapsed', !collapsed)"
        >
          <svg
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            aria-hidden="true"
            :style="{ transform: collapsed ? 'rotate(180deg)' : 'none' }"
          >
            <path d="m6 15 6-6 6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
        <span v-if="!imageUrl" class="badge tone-info">Rendert…</span>
      </div>
    </div>

    <input
      ref="fileInput"
      class="sr-only"
      type="file"
      accept="application/json,.json"
      @change="onFile"
    />

    <div ref="stageRef" class="studio-stage">
      <div
        v-if="canvasWidth > 0"
        ref="canvasRef"
        class="studio-canvas"
        :style="{ width: `${canvasWidth}px`, height: `${canvasHeight}px` }"
      >
        <img v-if="imageUrl" :src="imageUrl" alt="Overlay-Vorschau" />

        <div v-if="hasAnchorTarget && (!coarsePointer || positioning)" class="studio-hotzones">
          <button
            v-for="position in POSITIONS"
            :key="position.value"
            type="button"
            class="studio-hotzone"
            :class="[`is-${position.value}`, { 'is-active': activeAnchorPosition === position.value }]"
            :aria-label="position.label"
            :aria-pressed="activeAnchorPosition === position.value"
            @click="emit('position', position.value)"
          >
            <span>{{ position.label }}</span>
          </button>
        </div>

        <div v-if="showGuides" class="studio-guides" aria-hidden="true">
          <span class="studio-guide-safe"></span>
          <span class="studio-guide-v1"></span>
          <span class="studio-guide-v2"></span>
          <span class="studio-guide-h1"></span>
          <span class="studio-guide-h2"></span>
          <span
            v-if="snapLineX !== null"
            class="studio-snap-line is-vertical"
            :style="{ left: `${snapLineX}%` }"
          ></span>
          <span
            v-if="snapLineY !== null"
            class="studio-snap-line is-horizontal"
            :style="{ top: `${snapLineY}%` }"
          ></span>
        </div>

        <div
          v-for="layer in visibleCustomLayers"
          :key="`layer-${layer.id}`"
          class="studio-drag-box studio-layer-box"
          :class="{
            'is-inactive-layer': section !== 'layers' || (selectedLayerId !== layer.id && !(selectedLayerIds ?? []).includes(layer.id)),
            'is-locked': layer.locked,
          }"
          :style="layerBoxStyle(layer)"
          role="group"
          tabindex="0"
          :aria-label="`Ebene ${layer.name} positionieren`"
          @pointerdown="startLayerDrag($event, 'move', layer)"
          @keydown.left.exact.prevent="nudgeLayer(layer, -1, 0)"
          @keydown.right.exact.prevent="nudgeLayer(layer, 1, 0)"
          @keydown.up.exact.prevent="nudgeLayer(layer, 0, -1)"
          @keydown.down.exact.prevent="nudgeLayer(layer, 0, 1)"
          @keydown.shift.left.prevent="nudgeLayer(layer, -0.2, 0)"
          @keydown.shift.right.prevent="nudgeLayer(layer, 0.2, 0)"
          @keydown.shift.up.prevent="nudgeLayer(layer, 0, -0.2)"
          @keydown.shift.down.prevent="nudgeLayer(layer, 0, 0.2)"
        >
          <span class="studio-drag-label">{{ layer.name }}{{ layer.locked ? ' 🔒' : '' }}</span>
          <button
            v-if="section === 'layers' && selectedLayerId === layer.id && !layer.locked && !isAutoVideoFrame(layer)"
            type="button"
            class="studio-resize-handle"
            aria-label="Ebene skalieren"
            @pointerdown.stop="startLayerDrag($event, 'resize', layer)"
          ></button>
        </div>
      </div>

      <div v-if="canvasWidth === 0 || !imageUrl" class="studio-preview-empty">
        <span v-if="!imageUrl" class="spinner" aria-hidden="true"></span>
        {{ imageUrl ? 'Vorschau wird vorbereitet…' : 'Vorschau wird gerendert…' }}
      </div>

      <p v-if="error" class="studio-preview-error">{{ error }}</p>
    </div>

    <div class="studio-preview-foot">
      <div v-if="hasAnchorTarget" class="studio-anchors" role="group" aria-label="Overlay-Position">
        <button
          v-for="position in POSITIONS"
          :key="position.value"
          type="button"
          class="studio-anchor"
          :class="{ 'is-active': activeAnchorPosition === position.value }"
          :aria-label="position.label"
          :aria-pressed="activeAnchorPosition === position.value"
          :title="position.label"
          @click="emit('position', position.value)"
        >
          <span aria-hidden="true">{{ position.glyph }}</span>
        </button>
      </div>
      <p class="studio-preview-hint muted small">
        Ziehen oder Pfeiltasten; die Ecken rasten ein.
      </p>
      <button
        v-if="compact"
        type="button"
        class="btn btn-sm studio-position-btn"
        :class="positioning ? 'btn-primary' : 'btn-ghost'"
        :aria-pressed="positioning"
        @click="emit('update:positioning', !positioning)"
      >
        {{ positioning ? 'Fertig' : 'Positionieren' }}
      </button>
      <span class="badge tone-neutral">
        {{ sample ? 'Beispieldaten' : `${messages} Live-Nachrichten` }}
      </span>
      <span v-if="canvasActive" class="badge tone-success">Canvas live</span>
      <span v-else class="badge tone-neutral">Canvas inaktiv</span>
    </div>
  </section>
</template>

<style scoped>
.studio-layer-box.is-locked {
  border-style: dotted;
  cursor: default;
}
.studio-snap-line {
  position: absolute;
  pointer-events: none;
  background: var(--accent, #3b82f6);
  box-shadow: 0 0 6px var(--accent, #3b82f6);
  z-index: 5;
}
.studio-snap-line.is-vertical {
  top: 0;
  bottom: 0;
  width: 1.5px;
}
.studio-snap-line.is-horizontal {
  left: 0;
  right: 0;
  height: 1.5px;
}
</style>
