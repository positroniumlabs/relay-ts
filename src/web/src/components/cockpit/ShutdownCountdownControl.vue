<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { ShutdownCountdownMode, ShutdownCountdownSnapshot } from '@/src/api/types';
import { confirmAction } from '@/src/composables/useConfirm';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import { formatUptime } from '@/src/utils/format';

const { store, refreshStatus } = useStore();
const { pushToast } = useToast();

const nowMs = ref(Date.now());
let ticker: ReturnType<typeof setInterval> | null = null;

onMounted(() => {
  ticker = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
});

onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker);
  ticker = null;
});

const countdown = computed<ShutdownCountdownSnapshot | null>(() => store.status?.countdown ?? null);
const isActive = computed(() => Boolean(countdown.value?.active && countdown.value.target_at));

const remainingSeconds = computed<number>(() => {
  const cd = countdown.value;
  if (!cd?.active || !cd.target_at) return 0;
  const targetMs = Date.parse(cd.target_at);
  if (Number.isFinite(targetMs)) {
    return Math.max(0, Math.ceil((targetMs - nowMs.value) / 1000));
  }
  return Math.max(0, cd.remaining_seconds ?? 0);
});

const isUrgent = computed(() => isActive.value && remainingSeconds.value <= 60);

const targetFormatted = computed(() => {
  const cd = countdown.value;
  if (!cd?.target_at) return '';
  try {
    return new Intl.DateTimeFormat('de-DE', {
      timeZone: cd.timezone || 'Europe/Berlin',
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(cd.target_at));
  } catch {
    return new Date(cd.target_at).toLocaleString('de-DE');
  }
});

const composerOpen = ref(false);
const rootEl = ref<HTMLElement | null>(null);
const mode = ref<ShutdownCountdownMode>('relative');
const relativeMinutes = ref(30);
const dateTimeInput = ref('');
const timezone = ref('Europe/Berlin');
const label = ref('Stream endet in');
const completeYouTube = ref(true);
const disableAutoLive = ref(true);
const busy = ref(false);

function toggleComposer(): void {
  if (isActive.value) {
    rootEl.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return;
  }
  if (composerOpen.value) {
    composerOpen.value = false;
  } else {
    openComposer();
    rootEl.value?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

defineExpose({ toggleComposer, openComposer });

function defaultDateTimeLocal(): string {
  const d = new Date(Date.now() + 60 * 60_000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function openComposer(presetMinutes?: number): void {
  if (presetMinutes !== undefined) {
    mode.value = 'relative';
    relativeMinutes.value = presetMinutes;
  } else if (!dateTimeInput.value) {
    dateTimeInput.value = defaultDateTimeLocal();
  }
  composerOpen.value = true;
}

async function quickStartMinutes(minutes: number): Promise<void> {
  busy.value = true;
  try {
    const res = await api.countdown.start({
      mode: 'relative',
      duration_seconds: minutes * 60,
      label: label.value.trim() || 'Stream endet in',
      timezone: timezone.value.trim() || 'Europe/Berlin',
      complete_youtube_broadcast: completeYouTube.value,
      disable_autolive: disableAutoLive.value,
    });
    store.status = res.status;
    composerOpen.value = false;
    pushToast(`Abschalt-Countdown auf ${minutes} Min. gestartet.`, 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}

async function startConfigured(): Promise<void> {
  busy.value = true;
  try {
    const payload =
      mode.value === 'datetime'
        ? {
            mode: 'datetime' as const,
            target_at: dateTimeInput.value,
            timezone: timezone.value.trim() || 'Europe/Berlin',
            label: label.value.trim() || 'Stream endet in',
            complete_youtube_broadcast: completeYouTube.value,
            disable_autolive: disableAutoLive.value,
          }
        : {
            mode: 'relative' as const,
            duration_seconds: Math.max(1, Math.round(relativeMinutes.value || 1)) * 60,
            timezone: timezone.value.trim() || 'Europe/Berlin',
            label: label.value.trim() || 'Stream endet in',
            complete_youtube_broadcast: completeYouTube.value,
            disable_autolive: disableAutoLive.value,
          };
    const res = await api.countdown.start(payload);
    store.status = res.status;
    composerOpen.value = false;
    pushToast('Abschalt-Countdown gestartet.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}

async function adjust(deltaMinutes: number): Promise<void> {
  busy.value = true;
  try {
    const res = await api.countdown.adjust(deltaMinutes * 60);
    store.status = res.status;
    pushToast(
      `Countdown um ${deltaMinutes > 0 ? `+${deltaMinutes}` : deltaMinutes} Min. angepasst.`,
      'info',
    );
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}

async function cancel(): Promise<void> {
  busy.value = true;
  try {
    const res = await api.countdown.cancel();
    store.status = res.status;
    await refreshStatus();
    pushToast('Abschalt-Countdown abgebrochen.', 'info');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}

async function triggerNow(): Promise<void> {
  if (
    !(await confirmAction(
      'Countdown jetzt sofort auslösen?\n\nDer aktive Stream wird beendet und je nach Einstellung offline geschaltet.',
      { title: 'Stream sofort beenden', confirmLabel: 'Jetzt beenden' },
    ))
  ) {
    return;
  }
  busy.value = true;
  try {
    const res = await api.countdown.triggerNow();
    store.status = res.status;
    pushToast('Stream wurde über Countdown beendet.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div ref="rootEl" class="wb-countdown-wrap">
    <!-- Active countdown bar -->
    <div
      v-if="isActive"
      class="wb-countdown-bar"
      :class="{ 'is-urgent': isUrgent }"
      role="status"
      aria-live="polite"
    >
      <div class="wb-cd-left">
        <span class="tally-pill mono" :class="isUrgent ? 'is-pgm' : 'is-warn'">
          <span class="led" aria-hidden="true"></span>
          TIMER-MODUS AKTIV
        </span>
        <span class="wb-cd-time mono tabular">{{ formatUptime(remainingSeconds) }}</span>
        <span class="wb-cd-meta">
          <strong>{{ countdown?.label }}</strong>
          <template v-if="targetFormatted"> · Ende {{ targetFormatted }} Uhr</template>
          <template v-if="countdown?.complete_youtube_broadcast"> · YT-Offline</template>
          <template v-if="countdown?.disable_autolive"> · AutoLive-Sperre</template>
        </span>
      </div>
      <div class="wb-cd-actions">
        <button type="button" class="hw-btn sm mono" :disabled="busy" @click="adjust(5)">+5m</button>
        <button type="button" class="hw-btn sm mono" :disabled="busy" @click="adjust(15)">+15m</button>
        <button type="button" class="hw-btn sm mono" :disabled="busy" @click="adjust(30)">+30m</button>
        <button type="button" class="hw-btn sm danger-action" :disabled="busy" @click="triggerNow">
          Jetzt aus
        </button>
        <button type="button" class="hw-btn sm" :disabled="busy" @click="cancel">Abbrechen</button>
        <RouterLink to="/overlays?tab=studio" class="hw-btn sm">Widget →</RouterLink>
      </div>
    </div>

    <!-- Prominent idle Timer-Modus deck + expandable configurator -->
    <div v-else class="wb-countdown-idle" :class="{ 'is-open': composerOpen }">
      <div class="wb-cd-idle-row">
        <div class="wb-cd-left">
          <span class="tally-pill mono">
            <span class="led" aria-hidden="true"></span>
            TIMER-MODUS
          </span>
          <span class="wb-cd-idle-hint">
            <strong>Standby</strong> · Stream &amp; YouTube automatisch zu Datum oder nach Laufzeit beenden
          </span>
        </div>
        <div class="wb-cd-actions">
          <button type="button" class="hw-btn sm mono" :disabled="busy" @click="quickStartMinutes(15)">15m</button>
          <button type="button" class="hw-btn sm mono" :disabled="busy" @click="quickStartMinutes(30)">30m</button>
          <button type="button" class="hw-btn sm mono" :disabled="busy" @click="quickStartMinutes(60)">1h</button>
          <button type="button" class="hw-btn sm mono" :disabled="busy" @click="quickStartMinutes(120)">2h</button>
          <button
            type="button"
            class="hw-btn sm primary"
            :class="{ 'is-active': composerOpen }"
            @click="composerOpen ? (composerOpen = false) : openComposer()"
          >
            {{ composerOpen ? 'Schließen' : 'Datum / Zeit stellen…' }}
          </button>
          <RouterLink to="/overlays?tab=studio" class="hw-btn sm" title="Overlay-Widget im Studio einrichten">
            Widget →
          </RouterLink>
        </div>
      </div>

      <form v-if="composerOpen" class="wb-cd-form" @submit.prevent="startConfigured">
        <div class="wb-cd-form-grid">
          <label class="wb-cd-field">
            <span>Modus</span>
            <select v-model="mode" :disabled="busy">
              <option value="relative">Relative Dauer (Minuten)</option>
              <option value="datetime">Festes Datum &amp; Uhrzeit</option>
            </select>
          </label>
          <label v-if="mode === 'relative'" class="wb-cd-field">
            <span>Dauer (Minuten)</span>
            <input v-model.number="relativeMinutes" type="number" min="1" max="43200" :disabled="busy" />
          </label>
          <template v-else>
            <label class="wb-cd-field">
              <span>Endzeitpunkt</span>
              <input v-model="dateTimeInput" type="datetime-local" required :disabled="busy" />
            </label>
            <label class="wb-cd-field">
              <span>Zeitzone</span>
              <input v-model="timezone" type="text" placeholder="Europe/Berlin" :disabled="busy" />
            </label>
          </template>
          <label class="wb-cd-field">
            <span>Overlay-Label</span>
            <input v-model="label" type="text" maxlength="80" placeholder="Stream endet in" :disabled="busy" />
          </label>
        </div>
        <div class="wb-cd-form-foot">
          <div class="wb-cd-checks">
            <label class="wb-cd-check">
              <input v-model="completeYouTube" type="checkbox" :disabled="busy" />
              <span>YouTube-Broadcast sofort beenden (ohne Leerlauf-Schutz)</span>
            </label>
            <label class="wb-cd-check">
              <input v-model="disableAutoLive" type="checkbox" :disabled="busy" />
              <span>AutoLive nach Ende ausschalten</span>
            </label>
          </div>
          <button type="submit" class="hw-btn sm amber is-lit" :disabled="busy">
            Countdown starten
          </button>
        </div>
      </form>
    </div>
  </div>
</template>

<style scoped>
.wb-countdown-wrap {
  display: flex;
  flex-direction: column;
}
.wb-countdown-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 11px;
  border-radius: 3px;
  border: 1px solid var(--warning-border);
  border-left: 3px solid var(--warning);
  background: var(--warning-soft);
}
.wb-countdown-bar.is-urgent {
  border-color: var(--danger-border);
  border-left-color: var(--danger);
  background: var(--danger-soft);
}
.wb-countdown-idle {
  border: 1px solid rgba(245, 158, 11, 0.35);
  border-left: 3px solid var(--warning);
  background: var(--surface-2);
  border-radius: 3px;
  padding: 7px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.wb-countdown-idle.is-open {
  border-color: var(--accent-border);
  border-left-color: var(--accent);
}
.wb-cd-idle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.wb-cd-left {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  min-width: 0;
}
.wb-cd-time {
  font-size: 14px;
  font-weight: 800;
  color: var(--text-strong);
  letter-spacing: 0.04em;
}
.wb-cd-meta,
.wb-cd-idle-hint {
  font-size: 11px;
  color: var(--text-muted);
}
.wb-cd-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.wb-cd-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid var(--border);
}
.wb-cd-form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.wb-cd-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11px;
  color: var(--text-muted);
}
.wb-cd-field input,
.wb-cd-field select {
  padding: 5px 7px;
  font-size: 12px;
  border-radius: 3px;
  border: 1px solid var(--border-strong);
  background: var(--surface-1);
  color: var(--text-strong);
}
.wb-cd-form-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.wb-cd-checks {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.wb-cd-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text);
  cursor: pointer;
}
</style>
