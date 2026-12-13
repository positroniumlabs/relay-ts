import { ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { OverlayScene } from '@/src/api/types';
import { confirmAction } from '@/src/composables/useConfirm';

export interface UseStudioScenesOptions {
  isDirty: () => boolean;
  saveCurrent: () => Promise<void>;
  onActivated: () => Promise<void>;
  notify: (message: string, tone: 'success' | 'error') => void;
}

export function useStudioScenes(options: UseStudioScenesOptions) {
  const scenes = ref<OverlayScene[]>([]);
  const activeSceneId = ref<string | null>(null);
  const selectedSceneId = ref('');
  const sceneBusy = ref(false);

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

  async function createScene(name: string): Promise<void> {
    const trimmed = name.trim();
    if (!trimmed) return;
    sceneBusy.value = true;
    try {
      if (options.isDirty()) await options.saveCurrent();
      const res = await api.scenes.create({ name: trimmed });
      await loadScenes();
      selectedSceneId.value = res.scene.id;
      options.notify(`Szene „${res.scene.name}“ gespeichert.`, 'success');
    } catch (error) {
      options.notify(errorMessage(error), 'error');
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
      await options.onActivated();
      options.notify(`Szene „${res.scene.name}“ aktiviert.`, 'success');
    } catch (error) {
      options.notify(errorMessage(error), 'error');
    } finally {
      sceneBusy.value = false;
    }
  }

  async function overwriteSelectedScene(): Promise<void> {
    const id = selectedSceneId.value;
    if (!id) return;
    sceneBusy.value = true;
    try {
      if (options.isDirty()) await options.saveCurrent();
      await api.scenes.update(id, { capture_current: true });
      await loadScenes();
      options.notify('Szene mit aktuellem Stand überschrieben.', 'success');
    } catch (error) {
      options.notify(errorMessage(error), 'error');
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
      options.notify(`Szene „${scene.name}“ gelöscht.`, 'success');
    } catch (error) {
      options.notify(errorMessage(error), 'error');
    } finally {
      sceneBusy.value = false;
    }
  }

  return {
    scenes,
    activeSceneId,
    selectedSceneId,
    sceneBusy,
    loadScenes,
    createScene,
    activateScene,
    overwriteSelectedScene,
    removeSelectedScene,
  };
}
