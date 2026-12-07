<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type {
  OverlayLayer,
  OverlayMediaEntry,
  OverlayMediaPatch,
  VideoLayout,
} from '@/src/api/types';
import { api } from '@/src/api/client';
import { POSITIONS } from '@/src/overlay-studio';
import type {
  OverlayGeometry,
  OverlayPosition,
  PreviewAspect,
  Section,
  StudioPreviewItem,
} from '@/src/overlay-studio';
import { useMediaQuery } from '@/src/composables/useMediaQuery';

const props = defineProps<{
  imageUrl: string;
  error: string;
  resolution: string;
  section: Section;
  geometry: OverlayGeometry | null;
  overlayLabel: string;
  overlayStyle: Record<string, string>;
  items?: StudioPreviewItem[];
  videoLayout: VideoLayout | null;
  previewAspect: PreviewAspect;
  mediaEntries?: OverlayMediaEntry[];
  selectedMediaId?: string | null;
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
  'overlay-patch': [patch: Partial<OverlayGeometry>];
  'video-patch': [patch: Partial<VideoLayout>];
  'media-patch': [id: string, patch: OverlayMediaPatch, commit: boolean];
  'select-media': [id: string];
  'layer-patch': [id: string, patch: Partial<OverlayLayer>, commit: boolean];
  'select-layer': [id: string, multi: boolean];
  position: [position: OverlayPosition];
  undo: [];
  redo: [];
  export: [];
  import: [file: File];
  commit: [];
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
  target: 'overlay' | 'video' | 'media' | 'layer';
  mode: 'move' | 'resize';
  pointerId: number;
  startX: number;
  startY: number;
  baseX: number;
  baseY: number;
  baseSize: number;
  baseWidth: number;
  baseHeight: number;
  canvasWidth: number;
  canvasHeight: number;
  mediaId?: string;
  layerId?: string;
}

const mediaLivePos = ref<Record<string, { x: number; y: number; width: number }>>({});
const layerLivePos = ref<Record<string, { x: number; y: number; width: number; height: number }>>({});
const snapLineX = ref<number | null>(null);
const snapLineY = ref<number | null>(null);

const visibleCustomLayers = computed(() =>
  [...(props.customLayers ?? [])]
    .filter(
      (layer) =>
        !(layer.kind === 'media' && !layer.media_id) &&
        (layer.enabled || props.selectedLayerId === layer.id),
    )
    .sort((a, b) => a.z_index - b.z_index),
);

const unifiedMediaLayers = computed(() =>
  [...(props.customLayers ?? [])]
    .filter((l) => l.kind === 'media' && !l.media_id)
    .sort((a, b) => a.z_index - b.z_index),
);

const isMediaLayerSelected = computed(() => {
  if (props.section !== 'layers' || !props.selectedLayerId) return false;
  return unifiedMediaLayers.value.some((l) => l.id === props.selectedLayerId);
});

function ownerMediaLayer(entry: OverlayMediaEntry): OverlayLayer | null {
  const list = unifiedMediaLayers.value;
  if (list.length === 0) return null;
  if (entry.layer_id) {
    const matched = list.find((l) => l.id === entry.layer_id);
    if (matched) return matched;
  }
  return list[0] ?? null;
}

const visibleMediaEntries = computed(() => {
  const list = props.mediaEntries ?? [];
  return list.filter((entry) => {
    const owner = ownerMediaLayer(entry);
    const ownerActive = owner ? owner.enabled || props.selectedLayerId === owner.id : true;
    if (isMediaLayerSelected.value && entry.id === props.selectedMediaId) return true;
    return entry.visible && ownerActive;
  });
});

function isMediaEntryHighlighted(entry: OverlayMediaEntry): boolean {
  if (!isMediaLayerSelected.value) return false;
  const owner = ownerMediaLayer(entry);
  if (owner && props.selectedLayerId && owner.id !== props.selectedLayerId) return false;
  if (props.selectedMediaId && props.selectedMediaId !== entry.id) return false;
  return true;
}

function isAutoVideoFrame(layer: OverlayLayer): boolean {
  return layer.kind === 'video_frame' && layer.frame_follow_video !== false;
}

function layerBoxStyle(layer: OverlayLayer): Record<string, string> {
  if (isAutoVideoFrame(layer) && videoRect.value) {
    const [resW, resH] = resolutionSize();
    const pad = layer.frame_padding ?? 0;
    const left = Math.max(0, videoRect.value.x - pad);
    const top = Math.max(0, videoRect.value.y - pad);
    const right = Math.min(resW, videoRect.value.x + videoRect.value.width + pad);
    const bottom = Math.min(resH, videoRect.value.y + videoRect.value.height + pad);
    return {
      left: `${(left / resW) * 100}%`,
      top: `${(top / resH) * 100}%`,
      width: `${(Math.max(24, right - left) / resW) * 100}%`,
      height: `${(Math.max(24, bottom - top) / resH) * 100}%`,
      pointerEvents: props.section === 'video' ? 'none' : 'auto',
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

function mediaBoxStyle(entry: OverlayMediaEntry): Record<string, string> {
  const [resW, resH] = resolutionSize();
  const override = mediaLivePos.value[entry.id];
  const x = override ? override.x : entry.position_x;
  const y = override ? override.y : entry.position_y;
  const rw = override ? override.width : entry.render_width;
  const aspect = entry.width > 0 ? entry.height / entry.width : 1;
  const rh = Math.max(24, Math.round(rw * aspect));
  return {
    left: `${x}%`,
    top: `${y}%`,
    width: `${(rw / (resW || 1920)) * 100}%`,
    height: `${(rh / (resH || 1080)) * 100}%`,
    transform: 'translate(-50%, -50%)',
  };
}

function startMediaDrag(
  event: PointerEvent,
  mode: 'move' | 'resize',
  entry: OverlayMediaEntry,
): void {
  const canvas = canvasRef.value;
  if (!canvas || canvasWidth.value === 0) return;
  emit('select-media', entry.id);
  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);

  drag = {
    target: 'media',
    mode,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    baseX: entry.position_x,
    baseY: entry.position_y,
    baseSize: entry.render_width,
    baseWidth: entry.render_width,
    baseHeight: 0,
    canvasWidth: canvasWidth.value,
    canvasHeight: canvasHeight.value,
    mediaId: entry.id,
  };
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
}

function nudgeMedia(entry: OverlayMediaEntry, dxPct: number, dyPct: number): void {
  emit(
    'media-patch',
    entry.id,
    {
      position_x: Math.round(clamp(entry.position_x + dxPct, 0, 100)),
      position_y: Math.round(clamp(entry.position_y + dyPct, 0, 100)),
    },
    true,
  );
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
    target: 'layer',
    mode,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    baseX: layer.x,
    baseY: layer.y,
    baseSize: layer.style.font_size,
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
  const viewportCap = Math.max(300, window.innerHeight - 480);
  const height = rawHeight > 0 ? Math.min(rawHeight, viewportCap) : viewportCap;
  fitCanvas(width, height);
}

const videoRect = computed(() => {
  const layout = props.videoLayout;
  if (!layout) return null;
  const [width, height] = resolutionSize();
  const [aspectWidth, aspectHeight] = props.previewAspect.split(':').map(Number) as [
    number,
    number,
  ];
  const ratio = aspectWidth / aspectHeight;
  const baseWidth = width / height > ratio ? height * ratio : width;
  const baseHeight = width / height > ratio ? height : width / ratio;
  const scale = (layout.enabled ? layout.scale : 100) / 100;
  const positionX = layout.enabled ? layout.position_x : 50;
  const positionY = layout.enabled ? layout.position_y : 50;
  const videoWidth = baseWidth * scale;
  const videoHeight = baseHeight * scale;
  return {
    x: ((width - videoWidth) * positionX) / 100,
    y: ((height - videoHeight) * positionY) / 100,
    width: videoWidth,
    height: videoHeight,
  };
});

const videoBoxStyle = computed<Record<string, string>>((): Record<string, string> => {
  const rect = videoRect.value;
  if (!rect) return {};
  const [width, height] = resolutionSize();
  return {
    left: `${(Math.max(0, rect.x) / width) * 100}%`,
    top: `${(Math.max(0, rect.y) / height) * 100}%`,
    right: `${(Math.max(0, width - (rect.x + rect.width)) / width) * 100}%`,
    bottom: `${(Math.max(0, height - (rect.y + rect.height)) / height) * 100}%`,
  };
});

const videoCanMove = computed(() => {
  const rect = videoRect.value;
  if (!rect) return false;
  const [width, height] = resolutionSize();
  return Math.abs(width - rect.width) >= 1 || Math.abs(height - rect.height) >= 1;
});

function onDragMove(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const dx = ((event.clientX - drag.startX) / drag.canvasWidth) * resolutionSize()[0];
  const dy = ((event.clientY - drag.startY) / drag.canvasHeight) * resolutionSize()[1];

  if (drag.target === 'layer' && drag.layerId) {
    const dxPct = ((event.clientX - drag.startX) / drag.canvasWidth) * 100;
    const dyPct = ((event.clientY - drag.startY) / drag.canvasHeight) * 100;
    if (drag.mode === 'move') {
      let nextX = Math.round(clamp(drag.baseX + dxPct, 0, Math.max(0, 100 - drag.baseWidth)) * 10) / 10;
      let nextY = Math.round(clamp(drag.baseY + dyPct, 0, Math.max(0, 100 - drag.baseHeight)) * 10) / 10;
      if (showGuides.value) {
        const siblings = (props.customLayers ?? []).filter(
          (l) => l.enabled && l.id !== drag!.layerId && !(l.kind === 'media' && !l.media_id),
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
    return;
  }

  if (drag.target === 'media' && drag.mediaId) {
    if (drag.mode === 'move') {
      let nextX = Math.round(clamp(drag.baseX + ((event.clientX - drag.startX) / drag.canvasWidth) * 100, 0, 100));
      let nextY = Math.round(clamp(drag.baseY + ((event.clientY - drag.startY) / drag.canvasHeight) * 100, 0, 100));
      if (showGuides.value) {
        if (Math.abs(nextX - 50) <= 2) nextX = 50;
        if (Math.abs(nextY - 50) <= 2) nextY = 50;
      }
      mediaLivePos.value = {
        ...mediaLivePos.value,
        [drag.mediaId]: { x: nextX, y: nextY, width: drag.baseWidth },
      };
      emit('media-patch', drag.mediaId, { position_x: nextX, position_y: nextY }, false);
    } else {
      const nextWidth = Math.round(clamp(drag.baseWidth + dx, 48, 1280));
      mediaLivePos.value = {
        ...mediaLivePos.value,
        [drag.mediaId]: { x: drag.baseX, y: drag.baseY, width: nextWidth },
      };
      emit('media-patch', drag.mediaId, { render_width: nextWidth }, false);
    }
    return;
  }

  if (drag.target === 'video') {
    if (drag.mode === 'resize') {
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      emit('video-patch', {
        scale: Math.round(clamp(drag.baseSize + delta * 0.25, 50, 400)),
      });
      return;
    }
    const video = videoRect.value;
    if (!video) return;
    const [width, height] = resolutionSize();
    const rangeX = width - video.width;
    const rangeY = height - video.height;
    let nextX =
      Math.abs(rangeX) < 1
        ? drag.baseX
        : Math.round(clamp(drag.baseX + (dx * 100) / rangeX, 0, 100));
    let nextY =
      Math.abs(rangeY) < 1
        ? drag.baseY
        : Math.round(clamp(drag.baseY + (dy * 100) / rangeY, 0, 100));
    if (showGuides.value) {
      if (Math.abs(nextX - 50) <= 3) nextX = 50;
      if (Math.abs(nextY - 50) <= 3) nextY = 50;
    }
    emit('video-patch', {
      position_x: nextX,
      position_y: nextY,
    });
    return;
  }

  if (drag.mode === 'move') {
    let nextX = Math.round(clamp(drag.baseX + dx, -1920, 1920));
    let nextY = Math.round(clamp(drag.baseY + dy, -1080, 1080));
    if (showGuides.value) {
      if (Math.abs(nextX) <= 12) nextX = 0;
      if (Math.abs(nextY) <= 12) nextY = 0;
    }
    emit('overlay-patch', {
      offset_x: nextX,
      offset_y: nextY,
    });
    return;
  }

  const isLogo = props.section === 'logo';
  if (props.section === 'chat' && drag.baseWidth > 0 && drag.baseHeight > 0) {
    emit('overlay-patch', {
      width: Math.round(clamp(drag.baseWidth + dx, 180, 1400)),
      height: Math.round(clamp(drag.baseHeight + dy, 120, 1600)),
    });
    return;
  }
  const patch: Partial<OverlayGeometry> = {
    font_size: Math.round(
      clamp(drag.baseSize + dy * (isLogo ? 0.6 : 0.15), isLogo ? 32 : 8, isLogo ? 1024 : 96),
    ),
  };
  if (props.section === 'queue' && drag.baseWidth > 0 && Math.abs(dx) >= Math.abs(dy)) {
    patch.width = Math.round(clamp(drag.baseWidth + dx, 160, 1400));
  }
  emit('overlay-patch', patch);
}

function endDrag(event: PointerEvent): void {
  if (!drag || event.pointerId !== drag.pointerId) return;
  const wasOverlay = drag.target === 'overlay' || drag.target === 'video';
  const wasMediaId = drag.target === 'media' ? drag.mediaId : undefined;
  const wasLayerId = drag.target === 'layer' ? drag.layerId : undefined;
  const mediaSnap = wasMediaId ? mediaLivePos.value[wasMediaId] : undefined;
  const layerSnap = wasLayerId ? layerLivePos.value[wasLayerId] : undefined;
  drag = null;
  snapLineX.value = null;
  snapLineY.value = null;
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', endDrag);
  window.removeEventListener('pointercancel', endDrag);
  if (wasOverlay) emit('commit');
  if (wasLayerId && layerSnap) {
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
  if (wasMediaId && mediaSnap) {
    const copy = { ...mediaLivePos.value };
    delete copy[wasMediaId];
    mediaLivePos.value = copy;
    emit(
      'media-patch',
      wasMediaId,
      {
        position_x: mediaSnap.x,
        position_y: mediaSnap.y,
        render_width: mediaSnap.width,
      },
      true,
    );
  }
}

function startDrag(
  event: PointerEvent,
  mode: 'move' | 'resize',
  target: 'overlay' | 'video' = 'overlay',
  item?: StudioPreviewItem,
): void {
  const canvas = canvasRef.value;
  if (!canvas || canvasWidth.value === 0) return;
  if (target === 'video' && props.section !== 'video') {
    emit('select-section', 'video');
  }
  if (target === 'video' && !props.videoLayout?.enabled) {
    emit('video-patch', { enabled: true });
  }
  if (item && item.section !== props.section) {
    emit('select-section', item.section);
  }
  const activeGeo = item?.geometry ?? props.geometry;
  if (target === 'overlay' && !activeGeo) return;

  event.preventDefault();
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);

  const baseX = target === 'video' ? (props.videoLayout?.position_x ?? 50) : activeGeo!.offset_x;
  const baseY = target === 'video' ? (props.videoLayout?.position_y ?? 50) : activeGeo!.offset_y;
  const baseSize =
    target === 'video' ? (props.videoLayout?.scale ?? 100) : activeGeo!.font_size;

  drag = {
    target,
    mode,
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    baseX,
    baseY,
    baseSize,
    baseWidth: target === 'overlay' ? (activeGeo?.width ?? 0) : 0,
    baseHeight: target === 'overlay' ? (activeGeo?.height ?? 0) : 0,
    canvasWidth: canvasWidth.value,
    canvasHeight: canvasHeight.value,
  };

  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);
}

function nudgeOverlay(dx: number, dy: number): void {
  const geometry = props.geometry;
  if (!geometry) return;
  emit('overlay-patch', {
    offset_x: clamp(geometry.offset_x + dx, -1920, 1920),
    offset_y: clamp(geometry.offset_y + dy, -1080, 1080),
  });
  emit('commit');
}

function nudgeVideo(dx: number, dy: number): void {
  const layout = props.videoLayout;
  if (!layout) return;
  emit('video-patch', {
    enabled: true,
    position_x: Math.round(clamp(layout.position_x + dx, 0, 100)),
    position_y: Math.round(clamp(layout.position_y + dy, 0, 100)),
  });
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

        <div v-if="geometry && (!coarsePointer || positioning)" class="studio-hotzones">
          <button
            v-for="position in POSITIONS"
            :key="position.value"
            type="button"
            class="studio-hotzone"
            :class="[`is-${position.value}`, { 'is-active': geometry.position === position.value }]"
            :aria-label="position.label"
            :aria-pressed="geometry.position === position.value"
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

        <div
          v-if="(section === 'video' || videoLayout?.enabled) && videoLayout"
          class="studio-drag-box studio-video-box"
          :class="{
            'is-disabled': !videoLayout.enabled,
            'is-inactive-layer': section !== 'video',
          }"
          :style="videoBoxStyle"
          role="group"
          tabindex="0"
          aria-label="Video positionieren"
          @pointerdown="startDrag($event, 'move', 'video')"
          @keydown.left.prevent="nudgeVideo(-2, 0)"
          @keydown.right.prevent="nudgeVideo(2, 0)"
          @keydown.up.prevent="nudgeVideo(0, -2)"
          @keydown.down.prevent="nudgeVideo(0, 2)"
        >
          <span class="studio-drag-label">
            Video · {{ videoLayout.enabled ? `${videoLayout.scale} %` : 'Vollbild (ziehen zum Aktivieren)' }}
            <template v-if="section === 'video' && !videoCanMove"> · erst skalieren zum Verschieben</template>
          </span>
          <button
            v-if="section === 'video'"
            type="button"
            class="studio-resize-handle"
            aria-label="Video skalieren"
            @pointerdown.stop="startDrag($event, 'resize', 'video')"
          ></button>
        </div>

        <div
          v-for="entry in visibleMediaEntries"
          :key="`media-${entry.id}`"
          class="studio-drag-box studio-media-box"
          :class="{ 'is-inactive-layer': !isMediaEntryHighlighted(entry) }"
          :style="mediaBoxStyle(entry)"
          role="group"
          tabindex="0"
          :aria-label="`${entry.name} positionieren`"
          @pointerdown="startMediaDrag($event, 'move', entry)"
          @keydown.left.prevent="nudgeMedia(entry, -1, 0)"
          @keydown.right.prevent="nudgeMedia(entry, 1, 0)"
          @keydown.up.prevent="nudgeMedia(entry, 0, -1)"
          @keydown.down.prevent="nudgeMedia(entry, 0, 1)"
        >
          <img
            :src="api.overlayMedia.fileUrl(entry.id)"
            :alt="entry.name"
            class="studio-media-img"
            :style="{ opacity: entry.opacity }"
            draggable="false"
          />
          <span class="studio-drag-label">{{ entry.name }}</span>
          <button
            type="button"
            class="studio-resize-handle"
            aria-label="Medium skalieren"
            @pointerdown.stop="startMediaDrag($event, 'resize', entry)"
          ></button>
        </div>

        <template v-if="items && items.length > 0">
          <div
            v-for="item in items"
            :key="item.section"
            class="studio-drag-box"
            :class="{ 'is-inactive-layer': item.section !== section }"
            :style="item.style"
            role="group"
            tabindex="0"
            :aria-label="`${item.label} positionieren`"
            @pointerdown="startDrag($event, 'move', 'overlay', item)"
            @keydown.left.prevent="item.section === section && nudgeOverlay(-5, 0)"
            @keydown.right.prevent="item.section === section && nudgeOverlay(5, 0)"
            @keydown.up.prevent="item.section === section && nudgeOverlay(0, -5)"
            @keydown.down.prevent="item.section === section && nudgeOverlay(0, 5)"
          >
            <span class="studio-drag-label">{{ item.label }}</span>
            <button
              v-if="item.section === section"
              type="button"
              class="studio-resize-handle"
              aria-label="Größe ändern"
              @pointerdown.stop="startDrag($event, 'resize', 'overlay', item)"
            ></button>
          </div>
        </template>
        <div
          v-else-if="geometry"
          class="studio-drag-box"
          :style="overlayStyle"
          role="group"
          tabindex="0"
          :aria-label="`${overlayLabel} positionieren`"
          @pointerdown="startDrag($event, 'move')"
          @keydown.left.prevent="nudgeOverlay(-5, 0)"
          @keydown.right.prevent="nudgeOverlay(5, 0)"
          @keydown.up.prevent="nudgeOverlay(0, -5)"
          @keydown.down.prevent="nudgeOverlay(0, 5)"
        >
          <span class="studio-drag-label">{{ overlayLabel }}</span>
          <button
            type="button"
            class="studio-resize-handle"
            aria-label="Schriftgröße ändern"
            @pointerdown.stop="startDrag($event, 'resize')"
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
      <div v-if="geometry" class="studio-anchors" role="group" aria-label="Overlay-Position">
        <button
          v-for="position in POSITIONS"
          :key="position.value"
          type="button"
          class="studio-anchor"
          :class="{ 'is-active': geometry.position === position.value }"
          :aria-label="position.label"
          :aria-pressed="geometry.position === position.value"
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
.studio-media-box {
  border-style: dashed;
}
.studio-media-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  pointer-events: none;
  display: block;
}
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
