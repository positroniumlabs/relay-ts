import { computed, ref, type Ref, type ComputedRef } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { Streamer } from '@/src/api/types';
import type { PreviewTarget } from '@/src/utils/dashboard-preview';
import { confirmAction } from './useConfirm';
import { runOptimistic } from './useOptimistic';
import { useStore } from './useStore';
import { useToast } from './useToast';

export function useDashboardActions(
  pvwTarget: ComputedRef<PreviewTarget>,
  selectedPvwId: Ref<string | null>,
) {
  const { store, refreshStatus, refreshStreamers, refreshPlayback, applyQueue } = useStore();
  const { pushToast } = useToast();
  const busy = ref<string | null>(null);
  const soundboardPads = computed(() => (store.soundboard?.sounds ?? []).slice(0, 3));
  const activeSoundboardIds = computed(
    () => new Set((store.soundboard?.playing ?? []).map((p) => p.id)),
  );
  const activeSoundboardCount = computed(() => store.soundboard?.playing?.length ?? 0);
  const overlayMediaPads = computed(() => (store.overlayAlerts?.alerts ?? []).slice(0, 4));
  const activeOverlayMediaIds = computed(() => {
    const ids = new Set<string>();
    if (store.overlayAlerts?.active_trigger?.id) ids.add(store.overlayAlerts.active_trigger.id);
    return ids;
  });

  async function triggerOverlayMediaPad(id: string): Promise<void> {
    try {
      const res = await api.overlayAlerts.trigger(id);
      store.overlayAlerts = res.state;
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    }
  }
  /* ---------------------------------------------------------------- actions */

  async function run(
    key: string,
    action: () => Promise<unknown>,
    successMessage?: string,
  ): Promise<unknown> {
    busy.value = key;
    try {
      const result = await action();
      if (result && typeof result === 'object' && 'queue' in result) {
        const q = (result as { queue?: Parameters<typeof applyQueue>[0] }).queue;
        if (q) applyQueue(q);
      }
      await Promise.allSettled([refreshStatus(), refreshStreamers(), refreshPlayback()]);
      if (successMessage) pushToast(successMessage, 'success');
      return result;
    } catch (error) {
      pushToast(errorMessage(error), 'error');
      await Promise.allSettled([refreshStatus(), refreshStreamers(), refreshPlayback()]);
      return undefined;
    } finally {
      busy.value = null;
    }
  }

  async function restartSink(): Promise<void> {
    if (store.status?.sink.running) {
      const ok = await confirmAction(
        'YouTube-Sink wirklich neu starten? Bei laufender Sendung entsteht ein kurzer Reconnect.',
        { title: 'Sink neu starten', confirmLabel: 'Neu starten', tone: 'danger' },
      );
      if (!ok) return;
    }
    await run('sink', () => api.system.restartSink(), 'YouTube-Sink wird neu gestartet.');
  }

  async function reloadYaml(): Promise<void> {
    await run('reload', () => api.system.reload(), 'Konfiguration neu geladen.');
  }

  async function toggleManualScreen(kind: 'pause' | 'startup'): Promise<void> {
    if (store.status?.manual_screen === kind) {
      await run(`screen:${kind}:stop`, () => api.screens.stop(), 'Screen beendet.');
    } else {
      await run(
        `screen:${kind}:start`,
        () => api.screens.show(kind),
        kind === 'pause' ? 'Pausenscreen aktiv.' : 'Startbildschirm aktiv.',
      );
    }
  }

  async function playStreamerNow(streamer: Streamer): Promise<void> {
    busy.value = `switch:${streamer.id}`;
    try {
      await runOptimistic({
        patch: {
          state: 'starting',
          active_streamer_id: streamer.id,
          active_streamer_name: streamer.name,
        },
        mutation: async () => {
          const res = await api.playback.enqueue(streamer.id, 'now');
          applyQueue(res.queue);
          return res;
        },
        successMessage: `${streamer.name} wird gestartet.`,
      });
      await Promise.allSettled([refreshStreamers(), refreshPlayback()]);
    } finally {
      busy.value = null;
    }
  }

  async function queueStreamer(streamer: Streamer, mode: 'next' | 'end' = 'end'): Promise<void> {
    busy.value = `queue:${streamer.id}`;
    try {
      const result = await api.playback.enqueue(streamer.id, mode);
      applyQueue(result.queue);
      await refreshPlayback();
      pushToast(`„${streamer.name}“ zur Regie-Queue hinzugefügt.`, 'success');
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    } finally {
      busy.value = null;
    }
  }

  async function cutToPvw(): Promise<void> {
    const target = pvwTarget.value;
    if (target.kind === 'queue') {
      await run('cut', () => api.queue.play(target.queueIndex), `Cut zu „${target.title}“.`);
      return;
    }
    if (target.kind === 'streamer') {
      await playStreamerNow(target.streamer);
      selectedPvwId.value = null;
      return;
    }
    await run('next', () => api.playback.next(), 'Nächster Cue.');
  }

  async function stopSoundboard(): Promise<void> {
    try {
      await api.soundboard.stop('all');
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    }
  }

  async function triggerSoundboardPad(id: string): Promise<void> {
    if (activeSoundboardIds.value.has(id)) return stopSoundboard();
    try {
      await api.soundboard.play(id);
    } catch (error) {
      pushToast(errorMessage(error), 'error');
    }
  }

  return {
    busy,
    run,
    playStreamerNow,
    queueStreamer,
    cutToPvw,
    restartSink,
    reloadYaml,
    toggleManualScreen,
    soundboardPads,
    activeSoundboardIds,
    activeSoundboardCount,
    overlayMediaPads,
    activeOverlayMediaIds,
    triggerOverlayMediaPad,
    triggerSoundboardPad,
    stopSoundboard,
  };
}
