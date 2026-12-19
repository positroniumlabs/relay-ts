<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  MediaFile,
  ProgramConflict,
  ProgramControllerMode,
  ProgramDay,
  ProgramFillerConfig,
  ProgramGap,
  ProgramPlanResponse,
  ProgramSlot,
  ProgramSlotInput,
  ProgramSourceType,
} from '@/src/api/types';
import { confirmAction } from '@/src/composables/useConfirm';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';

const { store, refreshStreamers, refreshPlaylists } = useStore();
const { pushToast } = useToast();

const DAYS: { value: ProgramDay; label: string; short: string }[] = [
  { value: 'mon', label: 'Montag', short: 'Mo' },
  { value: 'tue', label: 'Dienstag', short: 'Di' },
  { value: 'wed', label: 'Mittwoch', short: 'Mi' },
  { value: 'thu', label: 'Donnerstag', short: 'Do' },
  { value: 'fri', label: 'Freitag', short: 'Fr' },
  { value: 'sat', label: 'Samstag', short: 'Sa' },
  { value: 'sun', label: 'Sonntag', short: 'So' },
];

const SOURCE_TYPES: { value: ProgramSourceType; label: string }[] = [
  { value: 'streamer', label: 'Streamer' },
  { value: 'streamer_group', label: 'Streamer-Gruppe' },
  { value: 'playlist', label: 'Playlist' },
  { value: 'queue', label: 'Regie-Queue' },
  { value: 'file', label: 'Lokales Video' },
  { value: 'screen', label: 'Screen (Pause/Start)' },
];

const COLOR_PRESETS = ['#3b82f6', '#10b981', '#f59e0b', '#6366f1', '#ec4899', '#06b6d4'];
const HOURS = [0, 3, 6, 9, 12, 15, 18, 21, 24];

const loading = ref(true);
const loadError = ref('');
const savingSlot = ref(false);
const savingFiller = ref(false);
const togglingAuto = ref(false);
const editingId = ref<string | null>(null);
const mediaFiles = ref<MediaFile[]>([]);
const programData = ref<ProgramPlanResponse | null>(null);
const fallbackText = ref('');
const fillerVideosText = ref('');

const slotDraft = reactive<ProgramSlotInput>({
  name: '',
  enabled: true,
  days: ['mon', 'tue', 'wed', 'thu', 'fri'],
  start_time: '20:00',
  end_time: '23:00',
  timezone: 'Europe/Berlin',
  color: '#3b82f6',
  source_type: 'streamer',
  source_target: '',
  fallback_targets: [],
  scene_id: '',
  filler_enabled: true,
  notes: '',
});

const fillerDraft = reactive<ProgramFillerConfig>({
  enabled: false,
  mode: 'rotate',
  videos: [],
  music_track: '',
  screen: 'pause',
  scene_id: '',
  wait_seconds_before_filler: 10,
});

const slots = computed<ProgramSlot[]>(() => programData.value?.plan.slots ?? []);
const conflicts = computed<ProgramConflict[]>(() => programData.value?.conflicts ?? []);
const gaps = computed<ProgramGap[]>(() => programData.value?.gaps ?? []);
const activeSlot = computed(() => programData.value?.state.activeSlot ?? null);
const nextSlot = computed(() => programData.value?.state.nextSlot ?? null);
const epg = computed(() => programData.value?.epg ?? null);
const autoEnabled = computed(() => programData.value?.plan.auto_enabled ?? false);
const controller = computed(() => programData.value?.controller ?? null);

const MODE_LABELS: Record<ProgramControllerMode, { label: string; tone: string }> = {
  disabled: { label: 'Automatik aus', tone: 'tone-neutral' },
  manual_hold: { label: 'Manuell / HOLD', tone: 'tone-warning' },
  slot: { label: 'Slot aktiv', tone: 'tone-success' },
  fallback: { label: 'Fallback aktiv', tone: 'tone-warning' },
  filler: { label: 'Filler aktiv', tone: 'tone-info' },
  idle: { label: 'Idle (Auto-Live)', tone: 'tone-neutral' },
};

const modeBadge = computed(() => {
  const mode = controller.value?.mode ?? (autoEnabled.value ? 'idle' : 'disabled');
  return MODE_LABELS[mode];
});

const slotById = computed(() => {
  const map = new Map<string, ProgramSlot>();
  for (const s of slots.value) map.set(s.id, s);
  return map;
});

const conflictedSlotIds = computed(() => {
  const ids = new Set<string>();
  for (const c of conflicts.value) {
    ids.add(c.slotA);
    ids.add(c.slotB);
  }
  return ids;
});

interface TimelineBlock {
  key: string;
  slot: ProgramSlot;
  day: ProgramDay;
  topPercent: number;
  heightPercent: number;
  continued: boolean;
  conflicted: boolean;
  rangeLabel: string;
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function formatDayShort(day: ProgramDay): string {
  return DAYS.find((d) => d.value === day)?.short ?? day;
}

function sourceLabel(type: ProgramSourceType, target: string): string {
  const t = SOURCE_TYPES.find((item) => item.value === type)?.label ?? type;
  return `${t}: ${target}`;
}

function formatDuration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0 && m > 0) return `${h} h ${m} m`;
  if (h > 0) return `${h} h`;
  return `${m} m`;
}

const timelineByDay = computed<Record<ProgramDay, TimelineBlock[]>>(() => {
  const result: Record<ProgramDay, TimelineBlock[]> = {
    mon: [],
    tue: [],
    wed: [],
    thu: [],
    fri: [],
    sat: [],
    sun: [],
  };
  const conflictSet = conflictedSlotIds.value;

  for (const slot of slots.value) {
    const start = toMinutes(slot.start_time);
    const end = toMinutes(slot.end_time);
    const conflicted = conflictSet.has(slot.id);
    for (const day of slot.days) {
      if (start < end) {
        result[day].push({
          key: `${slot.id}-${day}-0`,
          slot,
          day,
          topPercent: (start / 1440) * 100,
          heightPercent: Math.max(((end - start) / 1440) * 100, 2.2),
          continued: false,
          conflicted,
          rangeLabel: `${slot.start_time}–${slot.end_time}`,
        });
      } else {
        result[day].push({
          key: `${slot.id}-${day}-0`,
          slot,
          day,
          topPercent: (start / 1440) * 100,
          heightPercent: Math.max(((1440 - start) / 1440) * 100, 2.2),
          continued: false,
          conflicted,
          rangeLabel: `${slot.start_time}–24:00`,
        });
        if (end > 0) {
          const nextIdx = (DAYS.findIndex((d) => d.value === day) + 1) % DAYS.length;
          const nextDay = DAYS[nextIdx]!.value;
          result[nextDay].push({
            key: `${slot.id}-${nextDay}-cont-${day}`,
            slot,
            day: nextDay,
            topPercent: 0,
            heightPercent: Math.max((end / 1440) * 100, 2.2),
            continued: true,
            conflicted,
            rangeLabel: `00:00–${slot.end_time}`,
          });
        }
      }
    }
  }
  return result;
});

function syncFillerDraft(filler: ProgramFillerConfig): void {
  fillerDraft.enabled = filler.enabled;
  fillerDraft.mode = filler.mode;
  fillerDraft.videos = [...filler.videos];
  fillerDraft.music_track = filler.music_track ?? '';
  fillerDraft.screen = filler.screen;
  fillerDraft.scene_id = filler.scene_id ?? '';
  fillerDraft.wait_seconds_before_filler = filler.wait_seconds_before_filler;
  fillerVideosText.value = filler.videos.join('\n');
}

function defaultTargetForSource(type: ProgramSourceType): string {
  if (type === 'streamer') return store.streamers[0]?.id ?? '';
  if (type === 'playlist') return store.playlists[0]?.id ?? '';
  if (type === 'queue') return '__regie__';
  if (type === 'file') return mediaFiles.value[0] ? `file:${mediaFiles.value[0].filename}` : '';
  if (type === 'screen') return 'pause';
  return '';
}

function onSourceTypeChange(): void {
  slotDraft.source_target = defaultTargetForSource(slotDraft.source_type);
}

function resetSlotDraft(): void {
  editingId.value = null;
  slotDraft.name = '';
  slotDraft.enabled = true;
  slotDraft.days = ['mon', 'tue', 'wed', 'thu', 'fri'];
  slotDraft.start_time = '20:00';
  slotDraft.end_time = '23:00';
  slotDraft.timezone = 'Europe/Berlin';
  slotDraft.color = '#3b82f6';
  slotDraft.source_type = 'streamer';
  slotDraft.source_target = defaultTargetForSource('streamer');
  slotDraft.fallback_targets = [];
  slotDraft.scene_id = '';
  slotDraft.filler_enabled = true;
  slotDraft.notes = '';
  fallbackText.value = '';
}

function editSlot(slot: ProgramSlot): void {
  editingId.value = slot.id;
  slotDraft.name = slot.name;
  slotDraft.enabled = slot.enabled;
  slotDraft.days = [...slot.days];
  slotDraft.start_time = slot.start_time;
  slotDraft.end_time = slot.end_time;
  slotDraft.timezone = slot.timezone;
  slotDraft.color = slot.color;
  slotDraft.source_type = slot.source_type;
  slotDraft.source_target = slot.source_target;
  slotDraft.fallback_targets = [...slot.fallback_targets];
  slotDraft.scene_id = slot.scene_id ?? '';
  slotDraft.filler_enabled = slot.filler_enabled;
  slotDraft.notes = slot.notes ?? '';
  fallbackText.value = slot.fallback_targets.join('\n');
}

function toggleDay(day: ProgramDay): void {
  const idx = slotDraft.days.indexOf(day);
  if (idx >= 0) {
    if (slotDraft.days.length <= 1) return;
    slotDraft.days.splice(idx, 1);
  } else {
    slotDraft.days.push(day);
  }
}

function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n|,/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function appendMediaToFiller(filename: string): void {
  const token = `file:${filename}`;
  const current = parseLines(fillerVideosText.value);
  if (current.includes(token)) return;
  current.push(token);
  fillerVideosText.value = current.join('\n');
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = '';
  try {
    const [data, mediaRes] = await Promise.all([
      api.program.get(),
      api.media.list().catch(() => ({ files: [] as MediaFile[] })),
      refreshStreamers().catch(() => {}),
      refreshPlaylists().catch(() => {}),
    ]);
    programData.value = data;
    mediaFiles.value = mediaRes.files ?? [];
    syncFillerDraft(data.plan.filler);
    if (!editingId.value && !slotDraft.source_target) {
      slotDraft.source_target = defaultTargetForSource(slotDraft.source_type);
    }
  } catch (error) {
    loadError.value = errorMessage(error);
  } finally {
    loading.value = false;
  }
}

async function saveSlot(): Promise<void> {
  if (!slotDraft.name.trim()) {
    pushToast('Bitte einen Slot-Namen eingeben.', 'error');
    return;
  }
  if (!slotDraft.source_target.trim()) {
    pushToast('Bitte ein Ziel für den Slot angeben.', 'error');
    return;
  }
  savingSlot.value = true;
  try {
    const payload: ProgramSlotInput = {
      name: slotDraft.name.trim(),
      enabled: slotDraft.enabled,
      days: [...slotDraft.days],
      start_time: slotDraft.start_time,
      end_time: slotDraft.end_time,
      timezone: slotDraft.timezone.trim() || 'Europe/Berlin',
      color: slotDraft.color || '#3b82f6',
      source_type: slotDraft.source_type,
      source_target: slotDraft.source_target.trim(),
      fallback_targets: parseLines(fallbackText.value),
      filler_enabled: slotDraft.filler_enabled,
      ...(slotDraft.scene_id?.trim() ? { scene_id: slotDraft.scene_id.trim() } : {}),
      ...(slotDraft.notes?.trim() ? { notes: slotDraft.notes.trim() } : {}),
    };
    if (editingId.value) {
      await api.program.updateSlot(editingId.value, payload);
      pushToast('Programm-Slot aktualisiert.', 'success');
    } else {
      await api.program.createSlot(payload);
      pushToast('Programm-Slot angelegt.', 'success');
    }
    await load();
    resetSlotDraft();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    savingSlot.value = false;
  }
}

async function toggleSlotEnabled(slot: ProgramSlot): Promise<void> {
  try {
    await api.program.updateSlot(slot.id, { enabled: !slot.enabled });
    await load();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

async function deleteSlot(slot: ProgramSlot): Promise<void> {
  const ok = await confirmAction(`Slot „${slot.name}“ wirklich entfernen?`, {
    title: 'Programm-Slot löschen',
    confirmLabel: 'Löschen',
    tone: 'danger',
  });
  if (!ok) return;
  try {
    await api.program.deleteSlot(slot.id);
    if (editingId.value === slot.id) resetSlotDraft();
    pushToast('Programm-Slot gelöscht.', 'success');
    await load();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

async function toggleAutomation(): Promise<void> {
  togglingAuto.value = true;
  try {
    const next = !autoEnabled.value;
    await api.program.setAutomation(next);
    pushToast(
      next
        ? 'Automatische Programmsteuerung aktiviert.'
        : 'Automatische Programmsteuerung deaktiviert.',
      'success',
    );
    await load();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    togglingAuto.value = false;
  }
}

async function saveFiller(): Promise<void> {
  savingFiller.value = true;
  try {
    const payload: Partial<ProgramFillerConfig> = {
      enabled: fillerDraft.enabled,
      mode: fillerDraft.mode,
      videos: parseLines(fillerVideosText.value),
      screen: fillerDraft.screen,
      wait_seconds_before_filler: Number(fillerDraft.wait_seconds_before_filler) || 0,
      ...(fillerDraft.music_track?.trim() ? { music_track: fillerDraft.music_track.trim() } : {}),
      ...(fillerDraft.scene_id?.trim() ? { scene_id: fillerDraft.scene_id.trim() } : {}),
    };
    await api.program.updateFiller(payload);
    pushToast('Pausenüberbrücker gespeichert.', 'success');
    await load();
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    savingFiller.value = false;
  }
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="planner-stack">
    <p v-if="loadError" class="alert alert-error" role="alert">{{ loadError }}</p>

    <!-- Status / EPG summary -->
    <section class="card">
      <div class="card-head">
        <div class="card-head-left">
          <h2 class="card-title">EPG-Vorschau &amp; Steuerung</h2>
          <span class="badge" :class="modeBadge.tone">{{ modeBadge.label }}</span>
          <span v-if="controller?.waiting_for_filler" class="badge tone-warning">
            Warte auf Filler…
          </span>
        </div>
        <div class="card-head-actions">
          <button
            type="button"
            class="btn btn-sm"
            :class="autoEnabled ? 'btn-primary' : 'btn-secondary'"
            :disabled="loading || togglingAuto"
            @click="toggleAutomation"
          >
            {{ autoEnabled ? 'Automatik deaktivieren' : 'Automatik aktivieren' }}
          </button>
          <button type="button" class="btn btn-ghost btn-sm" :disabled="loading" @click="load">
            Aktualisieren
          </button>
        </div>
      </div>
      <p v-if="controller?.last_error" class="alert alert-error" role="alert">
        {{ controller.last_error }}
      </p>
      <p v-else-if="controller?.last_action" class="planner-hint">
        Letzte Aktion: <span class="mono">{{ controller.last_action }}</span>
        <template v-if="controller.last_action_at">
          · {{ new Date(controller.last_action_at).toLocaleString('de-DE') }}
        </template>
      </p>
      <p v-else class="planner-hint">
        Priorität bei aktiver Automatik: Manuell/HOLD → Aktiver Slot → Fallback-Kette → Filler →
        Auto-Live im Idle.
      </p>
      <div class="epg-grid">
        <div class="epg-tile">
          <span class="epg-label">Aktuell geplant</span>
          <strong class="epg-value">{{ activeSlot?.name ?? 'Kein Slot aktiv' }}</strong>
          <span v-if="programData?.state.usedFallback" class="badge tone-warning">Fallback</span>
          <span v-else-if="programData?.state.fillerActive" class="badge tone-info">Filler</span>
        </div>
        <div class="epg-tile">
          <span class="epg-label">Nächster Slot</span>
          <strong class="epg-value">{{ nextSlot?.name ?? '–' }}</strong>
          <span v-if="epg?.program_next_time" class="epg-sub mono">{{ epg.program_next_time }}</span>
        </div>
        <div class="epg-tile">
          <span class="epg-label">Konflikte</span>
          <strong class="epg-value" :class="conflicts.length ? 'text-danger' : 'text-ok'">
            {{ conflicts.length }}
          </strong>
          <span class="epg-sub">Überlappungen</span>
        </div>
        <div class="epg-tile">
          <span class="epg-label">Lücken</span>
          <strong class="epg-value">{{ gaps.length }}</strong>
          <span class="epg-sub">unbesetzte Fenster</span>
        </div>
      </div>
    </section>

    <!-- Weekly Timeline -->
    <section class="card">
      <div class="card-head">
        <h2 class="card-title">Wochen-Timeline (Mo–So)</h2>
        <span class="badge tone-neutral">{{ slots.length }} Slots</span>
      </div>
      <div v-if="loading" class="empty">
        <span class="spinner" aria-hidden="true"></span>
        <p>Programmplan wird geladen…</p>
      </div>
      <div v-else class="timeline-scroll">
        <div class="timeline-grid">
          <div class="timeline-axis">
            <div class="timeline-col-head">Zeit</div>
            <div class="timeline-axis-body">
              <span
                v-for="hour in HOURS"
                :key="hour"
                class="axis-mark mono"
                :style="{ top: `${(hour / 24) * 100}%` }"
              >
                {{ String(hour).padStart(2, '0') }}:00
              </span>
            </div>
          </div>

          <div v-for="day in DAYS" :key="day.value" class="timeline-col">
            <div class="timeline-col-head">{{ day.short }}</div>
            <div class="timeline-col-body">
              <div
                v-for="hour in HOURS.slice(1, -1)"
                :key="hour"
                class="timeline-hour-line"
                :style="{ top: `${(hour / 24) * 100}%` }"
              ></div>
              <button
                v-for="block in timelineByDay[day.value]"
                :key="block.key"
                type="button"
                class="timeline-block"
                :class="{
                  'is-disabled': !block.slot.enabled,
                  'is-conflicted': block.conflicted,
                  'is-continued': block.continued,
                }"
                :style="{
                  top: `${block.topPercent}%`,
                  height: `${block.heightPercent}%`,
                  '--slot-color': block.slot.color || '#3b82f6',
                }"
                :title="`${block.slot.name} (${block.rangeLabel}) · ${sourceLabel(block.slot.source_type, block.slot.source_target)}`"
                @click="editSlot(block.slot)"
              >
                <span class="block-time mono">{{ block.rangeLabel }}</span>
                <strong class="block-title">{{ block.slot.name }}</strong>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- Conflicts & Gaps -->
    <section v-if="conflicts.length || gaps.length" class="card">
      <div class="card-head">
        <h2 class="card-title">Konflikte &amp; Lücken</h2>
      </div>
      <div v-if="conflicts.length" class="check-group">
        <h3 class="check-title">Überlappungen</h3>
        <ul class="check-list">
          <li v-for="(c, idx) in conflicts" :key="idx" class="check-item is-conflict">
            <span class="badge tone-warning">{{ formatDayShort(c.day) }}</span>
            <span class="mono">{{ c.overlapStart }}–{{ c.overlapEnd }}</span>
            <span>
              „{{ slotById.get(c.slotA)?.name ?? c.slotA }}“ ↔ „{{
                slotById.get(c.slotB)?.name ?? c.slotB
              }}“
            </span>
          </li>
        </ul>
      </div>
      <div v-if="gaps.length" class="check-group">
        <h3 class="check-title">Unbesetzte Zeitfenster</h3>
        <ul class="check-list">
          <li v-for="(g, idx) in gaps" :key="idx" class="check-item">
            <span class="badge tone-neutral">{{ formatDayShort(g.day) }}</span>
            <span class="mono">{{ g.start }}–{{ g.end }}</span>
            <span class="text-muted">({{ formatDuration(g.durationMinutes) }})</span>
          </li>
        </ul>
      </div>
    </section>

    <!-- Slot Editor -->
    <form class="card" @submit.prevent="saveSlot">
      <div class="card-head">
        <h2 class="card-title">{{ editingId ? 'Slot bearbeiten' : 'Neuer Programm-Slot' }}</h2>
        <button v-if="editingId" type="button" class="btn btn-ghost btn-sm" @click="resetSlotDraft">
          Abbrechen
        </button>
      </div>

      <div class="form-grid">
        <div class="field">
          <label for="prog-name">Name</label>
          <input
            id="prog-name"
            v-model="slotDraft.name"
            type="text"
            placeholder="z. B. Abendprogramm"
            required
          />
        </div>

        <div class="field">
          <label for="prog-start">Start (HH:MM)</label>
          <input id="prog-start" v-model="slotDraft.start_time" type="time" required />
        </div>

        <div class="field">
          <label for="prog-end">Ende (HH:MM)</label>
          <input id="prog-end" v-model="slotDraft.end_time" type="time" required />
        </div>

        <div class="field">
          <label for="prog-tz">Zeitzone</label>
          <input id="prog-tz" v-model="slotDraft.timezone" type="text" placeholder="Europe/Berlin" />
        </div>

        <div class="field">
          <label for="prog-source-type">Quelltyp</label>
          <select id="prog-source-type" v-model="slotDraft.source_type" @change="onSourceTypeChange">
            <option v-for="t in SOURCE_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
        </div>

        <div class="field">
          <label for="prog-source-target">Ziel</label>
          <select
            v-if="slotDraft.source_type === 'streamer' && store.streamers.length"
            id="prog-source-target"
            v-model="slotDraft.source_target"
          >
            <option v-for="s in store.streamers" :key="s.id" :value="s.id">
              {{ s.name || s.id }}
            </option>
          </select>
          <select
            v-else-if="slotDraft.source_type === 'playlist' && store.playlists.length"
            id="prog-source-target"
            v-model="slotDraft.source_target"
          >
            <option v-for="p in store.playlists" :key="p.id" :value="p.id">
              {{ p.name || p.id }}
            </option>
          </select>
          <select
            v-else-if="slotDraft.source_type === 'screen'"
            id="prog-source-target"
            v-model="slotDraft.source_target"
          >
            <option value="pause">pause</option>
            <option value="startup">startup</option>
          </select>
          <input
            v-else
            id="prog-source-target"
            v-model="slotDraft.source_target"
            type="text"
            placeholder="Streamer-ID, file:video.mp4 oder __regie__"
            required
          />
        </div>

        <fieldset class="field field-wide" style="border: 0; padding: 0; margin: 0">
          <legend style="font-size: 12px; color: var(--text-muted); margin-bottom: 6px">
            Wochentage
          </legend>
          <div style="display: flex; flex-wrap: wrap; gap: 6px">
            <button
              v-for="day in DAYS"
              :key="day.value"
              type="button"
              class="btn btn-sm"
              :class="slotDraft.days.includes(day.value) ? 'btn-primary' : 'btn-ghost'"
              :aria-pressed="slotDraft.days.includes(day.value)"
              @click="toggleDay(day.value)"
            >
              {{ day.short }}
            </button>
          </div>
        </fieldset>

        <div class="field field-wide">
          <label for="prog-fallbacks">Fallback-Ziele (eins pro Zeile)</label>
          <textarea
            id="prog-fallbacks"
            v-model="fallbackText"
            rows="2"
            placeholder="streamer-b&#10;file:ersatz.mp4&#10;screen:pause"
          ></textarea>
        </div>

        <div class="field">
          <label for="prog-color">Farbe</label>
          <div class="color-row">
            <input id="prog-color" v-model="slotDraft.color" type="color" class="color-input" />
            <button
              v-for="preset in COLOR_PRESETS"
              :key="preset"
              type="button"
              class="color-swatch"
              :style="{ background: preset }"
              :aria-label="`Farbe ${preset}`"
              @click="slotDraft.color = preset"
            ></button>
          </div>
        </div>

        <div class="field">
          <label for="prog-scene">Szene (optional)</label>
          <input id="prog-scene" v-model="slotDraft.scene_id" type="text" placeholder="scene-id" />
        </div>

        <div class="field field-wide">
          <label for="prog-notes">Notizen (optional)</label>
          <input
            id="prog-notes"
            v-model="slotDraft.notes"
            type="text"
            placeholder="Interne Hinweise zur Sendung"
          />
        </div>

        <div class="form-actions field-wide">
          <label class="inline-check">
            <input v-model="slotDraft.enabled" type="checkbox" />
            Slot aktiv
          </label>
          <label class="inline-check">
            <input v-model="slotDraft.filler_enabled" type="checkbox" />
            Filler bei Ausfall erlauben
          </label>
          <button type="submit" class="btn btn-primary btn-sm" :disabled="savingSlot">
            {{ editingId ? 'Aktualisieren' : 'Slot anlegen' }}
          </button>
        </div>
      </div>
    </form>

    <!-- Slot list -->
    <section class="card">
      <div class="card-head">
        <h2 class="card-title">Angelegte Slots</h2>
        <span class="badge tone-neutral">{{ slots.length }}</span>
      </div>
      <p v-if="!loading && slots.length === 0" class="empty compact">
        Noch keine Programm-Slots angelegt.
      </p>
      <ul v-else class="session-list">
        <li v-for="slot in slots" :key="slot.id" class="session-item">
          <div class="session-main">
            <span class="slot-dot" :style="{ background: slot.color }"></span>
            <strong>{{ slot.name }}</strong>
            <span class="badge" :class="slot.enabled ? 'tone-success' : 'tone-neutral'">
              {{ slot.enabled ? 'Aktiv' : 'Pausiert' }}
            </span>
            <span class="badge tone-info mono">
              {{ slot.start_time }}–{{ slot.end_time }} · {{ slot.timezone }}
            </span>
            <span v-if="conflictedSlotIds.has(slot.id)" class="badge tone-warning">Konflikt</span>
          </div>
          <p class="session-meta">
            {{ slot.days.map(formatDayShort).join(', ') }} ·
            {{ sourceLabel(slot.source_type, slot.source_target) }}
            <template v-if="slot.fallback_targets.length">
              · Fallback: {{ slot.fallback_targets.join(' → ') }}
            </template>
          </p>
          <div style="display: flex; flex-wrap: wrap; gap: 6px">
            <button type="button" class="btn btn-ghost btn-sm" @click="toggleSlotEnabled(slot)">
              {{ slot.enabled ? 'Deaktivieren' : 'Aktivieren' }}
            </button>
            <button type="button" class="btn btn-ghost btn-sm" @click="editSlot(slot)">
              Bearbeiten
            </button>
            <button type="button" class="btn btn-ghost btn-sm" @click="deleteSlot(slot)">
              Löschen
            </button>
          </div>
        </li>
      </ul>
    </section>

    <!-- Filler Config -->
    <form class="card" @submit.prevent="saveFiller">
      <div class="card-head">
        <h2 class="card-title">Pausenüberbrücker &amp; Filler</h2>
        <span class="badge" :class="fillerDraft.enabled ? 'tone-success' : 'tone-neutral'">
          {{ fillerDraft.enabled ? 'Aktiv' : 'Aus' }}
        </span>
      </div>
      <div class="form-grid">
        <div class="field">
          <label for="filler-mode">Modus</label>
          <select id="filler-mode" v-model="fillerDraft.mode">
            <option value="rotate">Rotierend</option>
            <option value="single">Einzelclip</option>
            <option value="random">Zufällig</option>
          </select>
        </div>

        <div class="field">
          <label for="filler-screen">Fallback-Screen</label>
          <select id="filler-screen" v-model="fillerDraft.screen">
            <option value="pause">Pausenscreen</option>
            <option value="startup">Startscreen</option>
            <option value="none">Keiner</option>
          </select>
        </div>

        <div class="field">
          <label for="filler-wait">Wartezeit vor Filler (s)</label>
          <input
            id="filler-wait"
            v-model.number="fillerDraft.wait_seconds_before_filler"
            type="number"
            min="0"
            max="600"
          />
        </div>

        <div class="field">
          <label for="filler-music">Musik-Track (optional)</label>
          <input
            id="filler-music"
            v-model="fillerDraft.music_track"
            type="text"
            placeholder="soundboard-track"
          />
        </div>

        <div class="field field-wide">
          <label for="filler-videos">Filler-Videos (eins pro Zeile, z. B. file:bump.mp4)</label>
          <textarea
            id="filler-videos"
            v-model="fillerVideosText"
            rows="3"
            placeholder="file:trailer1.mp4&#10;file:trailer2.mp4"
          ></textarea>
          <div v-if="mediaFiles.length" class="media-chips">
            <button
              v-for="file in mediaFiles.slice(0, 12)"
              :key="file.filename"
              type="button"
              class="btn btn-ghost btn-sm"
              @click="appendMediaToFiller(file.filename)"
            >
              + {{ file.filename }}
            </button>
          </div>
        </div>

        <div class="form-actions field-wide">
          <label class="inline-check">
            <input v-model="fillerDraft.enabled" type="checkbox" />
            Filler aktiv
          </label>
          <button type="submit" class="btn btn-primary btn-sm" :disabled="savingFiller">
            Filler speichern
          </button>
        </div>
      </div>
    </form>
  </div>
</template>

<style scoped>
.planner-stack {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.card-head-left,
.card-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.planner-hint {
  margin: 0 0 12px;
  font-size: 12px;
  color: var(--text-muted);
}

.epg-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: 10px;
}

.epg-tile {
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.epg-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}

.epg-value {
  font-size: 15px;
  color: var(--text-strong);
}

.epg-sub {
  font-size: 12px;
  color: var(--text-muted);
}

.text-danger {
  color: #f59e0b;
}

.text-ok {
  color: #10b981;
}

.timeline-scroll {
  overflow-x: auto;
}

.timeline-grid {
  display: grid;
  grid-template-columns: 52px repeat(7, minmax(105px, 1fr));
  min-width: 780px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  background: var(--surface-2);
}

.timeline-col,
.timeline-axis {
  border-right: 1px solid var(--border);
}

.timeline-col:last-child {
  border-right: 0;
}

.timeline-col-head {
  font-size: 12px;
  font-weight: 600;
  text-align: center;
  padding: 6px 4px;
  border-bottom: 1px solid var(--border);
  color: var(--text-muted);
}

.timeline-axis-body,
.timeline-col-body {
  position: relative;
  height: 360px;
}

.axis-mark {
  position: absolute;
  left: 4px;
  right: 4px;
  transform: translateY(-50%);
  font-size: 10px;
  color: var(--text-dim);
  text-align: right;
  padding-right: 4px;
}

.timeline-hour-line {
  position: absolute;
  left: 0;
  right: 0;
  border-top: 1px dashed var(--border);
  opacity: 0.45;
  pointer-events: none;
}

.timeline-block {
  position: absolute;
  left: 3px;
  right: 3px;
  border: 1px solid color-mix(in srgb, var(--slot-color) 80%, #fff 10%);
  background: color-mix(in srgb, var(--slot-color) 28%, var(--surface-1));
  color: var(--text-strong);
  border-radius: var(--radius-control);
  padding: 2px 5px;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.timeline-block:hover {
  background: color-mix(in srgb, var(--slot-color) 42%, var(--surface-1));
}

.timeline-block.is-disabled {
  opacity: 0.45;
  border-style: dashed;
}

.timeline-block.is-conflicted {
  border-color: #f59e0b;
  box-shadow: inset 0 0 0 1px #f59e0b;
}

.timeline-block.is-continued {
  border-top-style: dotted;
}

.block-time {
  font-size: 10px;
  color: var(--text-muted);
  white-space: nowrap;
}

.block-title {
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.check-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.check-group + .check-group {
  margin-top: 12px;
}

.check-title {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.check-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.check-item {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}

.field-wide {
  grid-column: 1 / -1;
}

.color-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.color-input {
  width: 34px;
  height: 28px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: var(--radius-control);
  background: transparent;
}

.color-swatch {
  width: 20px;
  height: 20px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border);
  cursor: pointer;
}

.inline-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}

.slot-dot {
  width: 10px;
  height: 10px;
  border-radius: var(--radius-pill);
  display: inline-block;
  flex-shrink: 0;
}

.media-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 6px;
}
</style>
