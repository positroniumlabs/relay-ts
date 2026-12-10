import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { PauseAsset, PausePreviewInput, PauseSituationKey, Settings } from '@/src/api/types';
import { confirmAction } from '@/src/composables/useConfirm';
import { useToast } from '@/src/composables/useToast';

function pauseFileName(path: string): string | null {
  const normalized = path.split('?')[0] ?? path;
  const filename = normalized.split('/').pop();
  return filename && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(filename) ? filename : null;
}

function assetMetadata(asset: PauseAsset | null): string {
  if (!asset) return '';
  const parts = [asset.kind.toUpperCase(), `${Math.round(asset.size / 1024)} KB`];
  if (asset.width && asset.height) parts.push(`${asset.width}×${asset.height}`);
  if (asset.duration) parts.push(`${asset.duration.toFixed(1)} s`);
  if (asset.loopable) parts.push('loop');
  return parts.join(' · ');
}

export function usePauseAssets(form: Ref<Settings | null>) {
  const { pushToast } = useToast();

  const pauseUploading = ref<'background' | 'font' | null>(null);
  const pauseSituationTab = ref<PauseSituationKey>('manual');
  const pauseSituationAssets = ref<Record<PauseSituationKey, PauseAsset | null>>({
    disconnect: null,
    offline: null,
    manual: null,
  });
  const pauseSituationPreviewUrls = ref<Record<PauseSituationKey, string>>({
    disconnect: '',
    offline: '',
    manual: '',
  });
  const pauseSituationPreviewKinds = ref<Record<PauseSituationKey, 'image' | 'video' | null>>({
    disconnect: null,
    offline: null,
    manual: null,
  });
  const pauseFontAsset = ref<PauseAsset | null>(null);
  const startupAsset = ref<PauseAsset | null>(null);
  const startupPreviewUrl = ref('');
  const startupPreviewKind = ref<'image' | 'video' | null>(null);
  const pauseComposedUrl = ref('');
  const startupComposedUrl = ref('');
  const composedPreviewError = ref('');

  let composedTimer: number | null = null;
  let composedAbort: AbortController | null = null;

  function currentPauseBackgroundPath(situation: PauseSituationKey): string {
    const pause = form.value?.pause;
    if (!pause) return '';
    const sitBg = pause.situations?.[situation]?.background?.trim() ?? '';
    if (sitBg) return sitBg;
    if (situation === 'disconnect') {
      return pause.disconnect_asset?.trim() || pause.background.trim();
    }
    return pause.background.trim();
  }

  const pauseAsset = computed(
    () => pauseSituationAssets.value[pauseSituationTab.value] ?? pauseFontAsset.value,
  );

  const pausePreviewSource = computed(() => {
    const sit = pauseSituationTab.value;
    if (pauseSituationPreviewUrls.value[sit]) return pauseSituationPreviewUrls.value[sit];
    const path = currentPauseBackgroundPath(sit);
    if (!path.startsWith('/app/data/pause/') && !path.startsWith('data/pause/')) return '';
    const filename = pauseFileName(path);
    return filename ? api.pause.assetUrl(filename) : '';
  });

  const pausePreviewIsVideo = computed(() => {
    const sit = pauseSituationTab.value;
    if (pauseSituationPreviewUrls.value[sit] && pauseSituationPreviewKinds.value[sit]) {
      return pauseSituationPreviewKinds.value[sit] === 'video';
    }
    const path = currentPauseBackgroundPath(sit);
    return /\.(mp4|webm|mov|mkv|m4v)$/i.test(path.split('?')[0] ?? path);
  });

  const startupPreviewSource = computed(() => {
    if (startupPreviewUrl.value) return startupPreviewUrl.value;
    const path = form.value?.startup.background ?? '';
    if (!path.startsWith('/app/data/pause/') && !path.startsWith('data/pause/')) return '';
    const filename = pauseFileName(path);
    return filename ? api.pause.assetUrl(filename) : '';
  });

  const startupPreviewIsVideo = computed(() => {
    if (startupPreviewUrl.value && startupPreviewKind.value) {
      return startupPreviewKind.value === 'video';
    }
    const path = form.value?.startup.background ?? '';
    return /\.(mp4|webm|mov|mkv|m4v)$/i.test(path.split('?')[0] ?? path);
  });

  const pauseAssetMetadata = computed(() => assetMetadata(pauseAsset.value));
  const startupAssetMetadata = computed(() => assetMetadata(startupAsset.value));

  function slateSignature(screen: 'pause' | 'startup'): string {
    const section = form.value?.[screen];
    if (!section) return '';
    if (screen === 'pause') {
      const pauseSection = form.value!.pause;
      const sitKey = pauseSituationTab.value;
      const sit = pauseSection.situations?.[sitKey];
      return JSON.stringify([
        sitKey,
        sit ? sit.text : pauseSection.text,
        sit ? sit.subtext : pauseSection.subtext,
        sit?.color || pauseSection.color,
        currentPauseBackgroundPath(sitKey),
        pauseSection.font,
        sit?.text_color || pauseSection.text_color,
        sit?.fit ?? pauseSection.fit,
      ]);
    }
    return JSON.stringify([
      section.text,
      section.subtext,
      section.color,
      section.background,
      section.font,
      section.text_color,
      section.fit,
    ]);
  }

  const pauseComposedSignature = computed(() => slateSignature('pause'));
  const startupComposedSignature = computed(() => slateSignature('startup'));

  function slateDraft(screen: 'pause' | 'startup'): PausePreviewInput {
    if (screen === 'pause') {
      const pauseSection = form.value!.pause;
      const sitKey = pauseSituationTab.value;
      const sit = pauseSection.situations?.[sitKey];
      return {
        screen: 'pause',
        situation: sitKey,
        text: sit ? sit.text : pauseSection.text,
        subtext: sit ? sit.subtext : pauseSection.subtext,
        color: sit?.color.trim() || pauseSection.color,
        background: currentPauseBackgroundPath(sitKey),
        font: pauseSection.font.trim(),
        text_color: sit?.text_color.trim() || pauseSection.text_color.trim() || 'white',
        fit: sit?.fit ?? pauseSection.fit,
      };
    }
    const section = form.value!.startup;
    return {
      screen,
      text: section.text,
      subtext: section.subtext,
      color: section.color,
      background: section.background.trim(),
      font: section.font.trim(),
      text_color: section.text_color.trim() || 'white',
      fit: section.fit,
    };
  }

  function setComposedUrl(screen: 'pause' | 'startup', blob: Blob): void {
    const target = screen === 'startup' ? startupComposedUrl : pauseComposedUrl;
    if (target.value) URL.revokeObjectURL(target.value);
    target.value = URL.createObjectURL(blob);
  }

  async function refreshComposedPreviews(): Promise<void> {
    if (!form.value) return;
    composedAbort?.abort();
    const controller = new AbortController();
    composedAbort = controller;
    try {
      const [pause, startup] = await Promise.all([
        api.pause.preview(slateDraft('pause'), controller.signal),
        api.pause.preview(slateDraft('startup'), controller.signal),
      ]);
      if (controller.signal.aborted) return;
      setComposedUrl('pause', pause);
      setComposedUrl('startup', startup);
      composedPreviewError.value = '';
    } catch (error) {
      if (controller.signal.aborted) return;
      composedPreviewError.value = errorMessage(error);
    }
  }

  function scheduleComposedPreviews(): void {
    if (composedTimer !== null) window.clearTimeout(composedTimer);
    composedTimer = window.setTimeout(() => {
      composedTimer = null;
      void refreshComposedPreviews();
    }, 350);
  }

  watch([pauseComposedSignature, startupComposedSignature], scheduleComposedPreviews, {
    immediate: true,
  });

  function isPauseFilenameReferencedElsewhere(
    filename: string,
    excludingTarget: 'pause' | 'startup',
    excludingSituation?: PauseSituationKey,
  ): boolean {
    if (!form.value) return false;
    const refs: string[] = [];
    if (excludingTarget !== 'startup' && form.value.startup.background) {
      refs.push(form.value.startup.background);
    }
    if (excludingTarget !== 'pause' && form.value.pause.background) {
      refs.push(form.value.pause.background);
    }
    if (excludingTarget === 'pause' && form.value.pause.situations) {
      for (const key of ['disconnect', 'offline', 'manual'] as const) {
        if (key !== excludingSituation && form.value.pause.situations[key]?.background) {
          refs.push(form.value.pause.situations[key].background);
        }
      }
    }
    return refs.some((refPath) => pauseFileName(refPath) === filename);
  }

  async function uploadPauseAsset(
    kind: 'background' | 'font',
    event: Event,
    target: 'pause' | 'startup' = 'pause',
    situation?: PauseSituationKey,
  ): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file || !form.value) return;
    pauseUploading.value = kind;
    try {
      const asset = await api.pause.upload(file);
      if (target === 'startup') {
        if (kind === 'background') {
          form.value.startup.background = asset.path;
          if (startupPreviewUrl.value) URL.revokeObjectURL(startupPreviewUrl.value);
          startupPreviewUrl.value = URL.createObjectURL(file);
          startupPreviewKind.value = asset.kind === 'video' ? 'video' : 'image';
        } else {
          form.value.startup.font = asset.path;
        }
        startupAsset.value = asset;
      } else if (kind === 'background') {
        const sitKey = situation ?? pauseSituationTab.value;
        const sit = form.value.pause.situations?.[sitKey];
        if (sit) sit.background = asset.path;
        else form.value.pause.background = asset.path;
        if (pauseSituationPreviewUrls.value[sitKey]) {
          URL.revokeObjectURL(pauseSituationPreviewUrls.value[sitKey]);
        }
        pauseSituationPreviewUrls.value[sitKey] = URL.createObjectURL(file);
        pauseSituationPreviewKinds.value[sitKey] = asset.kind === 'video' ? 'video' : 'image';
        pauseSituationAssets.value[sitKey] = asset;
      } else {
        form.value.pause.font = asset.path;
        pauseFontAsset.value = asset;
      }
      pushToast(asset.warning ?? 'Datei hochgeladen.', asset.warning ? 'info' : 'success');
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    } finally {
      pauseUploading.value = null;
    }
  }

  async function removePauseAsset(
    kind: 'background' | 'font',
    target: 'pause' | 'startup' = 'pause',
    situation?: PauseSituationKey,
  ): Promise<void> {
    if (!form.value) return;
    const sitKey = situation ?? pauseSituationTab.value;
    const sit = target === 'pause' ? form.value.pause.situations?.[sitKey] : undefined;
    const path =
      kind === 'font'
        ? target === 'startup'
          ? form.value.startup.font
          : form.value.pause.font
        : target === 'startup'
          ? form.value.startup.background
          : (sit?.background ?? form.value.pause.background);
    if (!path) return;
    const filename = pauseFileName(path);
    const localAsset = path.startsWith('/app/data/pause/') || path.startsWith('data/pause/');
    const clearPath = () => {
      if (target === 'startup') {
        if (kind === 'background') form.value!.startup.background = '';
        else form.value!.startup.font = '';
      } else if (kind === 'background') {
        if (sit) sit.background = '';
        if (form.value!.pause.background === path) form.value!.pause.background = '';
        if (sitKey === 'disconnect' && form.value!.pause.disconnect_asset === path) {
          form.value!.pause.disconnect_asset = '';
        }
      } else {
        form.value!.pause.font = '';
      }
    };
    if (!filename || !localAsset || isPauseFilenameReferencedElsewhere(filename, target, sitKey)) {
      clearPath();
      if (target === 'pause' && kind === 'background') {
        if (pauseSituationPreviewUrls.value[sitKey]) {
          URL.revokeObjectURL(pauseSituationPreviewUrls.value[sitKey]);
        }
        pauseSituationPreviewUrls.value[sitKey] = '';
        pauseSituationPreviewKinds.value[sitKey] = null;
        pauseSituationAssets.value[sitKey] = null;
      }
      return;
    }
    if (
      !(await confirmAction('Datei wirklich löschen?', {
        title: 'Datei löschen',
        confirmLabel: 'Löschen',
      }))
    ) {
      return;
    }
    try {
      await api.pause.remove(filename);
      clearPath();
      if (target === 'startup') {
        if (kind === 'background') {
          if (startupPreviewUrl.value) URL.revokeObjectURL(startupPreviewUrl.value);
          startupPreviewUrl.value = '';
          startupPreviewKind.value = null;
        }
        startupAsset.value = null;
      } else if (kind === 'background') {
        if (pauseSituationPreviewUrls.value[sitKey]) {
          URL.revokeObjectURL(pauseSituationPreviewUrls.value[sitKey]);
        }
        pauseSituationPreviewUrls.value[sitKey] = '';
        pauseSituationPreviewKinds.value[sitKey] = null;
        pauseSituationAssets.value[sitKey] = null;
      } else {
        pauseFontAsset.value = null;
      }
      pushToast('Datei gelöscht.', 'success');
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    }
  }

  onBeforeUnmount(() => {
    for (const url of Object.values(pauseSituationPreviewUrls.value)) {
      if (url) URL.revokeObjectURL(url);
    }
    if (startupPreviewUrl.value) URL.revokeObjectURL(startupPreviewUrl.value);
    if (pauseComposedUrl.value) URL.revokeObjectURL(pauseComposedUrl.value);
    if (startupComposedUrl.value) URL.revokeObjectURL(startupComposedUrl.value);
    if (composedTimer !== null) window.clearTimeout(composedTimer);
    composedAbort?.abort();
  });

  return {
    pauseUploading,
    pauseSituationTab,
    pauseAsset,
    pausePreviewSource,
    pausePreviewIsVideo,
    startupAsset,
    startupPreviewSource,
    startupPreviewIsVideo,
    pauseAssetMetadata,
    startupAssetMetadata,
    pauseComposedUrl,
    startupComposedUrl,
    composedPreviewError,
    uploadPauseAsset,
    removePauseAsset,
  };
}
