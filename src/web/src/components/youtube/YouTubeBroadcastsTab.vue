<script setup lang="ts">
import type { YouTubeBroadcast } from '@/src/api/types';
import YouTubeLiveChat from '@/src/components/YouTubeLiveChat.vue';
import { formatDateTime } from '@/src/utils/format';

const BROADCAST_STATUS: Record<string, { label: string; tone: string }> = {
  live: { label: 'Live', tone: 'tone-success' },
  testing: { label: 'Test', tone: 'tone-info' },
  ready: { label: 'Bereit', tone: 'tone-success' },
  created: { label: 'Geplant', tone: 'tone-neutral' },
  complete: { label: 'Beendet', tone: 'tone-neutral' },
  revoked: { label: 'Widerrufen', tone: 'tone-danger' },
};

const PRIVACY_LABELS: Record<string, string> = {
  public: 'Öffentlich',
  unlisted: 'Nicht gelistet',
  private: 'Privat',
};

const STREAM_STATUS_LABELS: Record<string, string> = {
  active: 'Aktiv',
  ready: 'Bereit',
  inactive: 'Inaktiv',
  created: 'Neu',
  error: 'Fehler',
};

const HEALTH_LABELS: Record<string, string> = {
  good: 'gut',
  ok: 'ok',
  bad: 'schlecht',
  noData: 'keine Daten',
};

function broadcastStatusLabel(value: string): string {
  return BROADCAST_STATUS[value]?.label ?? value;
}

function broadcastTone(value: string): string {
  return BROADCAST_STATUS[value]?.tone ?? 'tone-neutral';
}

function privacyLabel(value: string): string {
  return PRIVACY_LABELS[value] ?? value;
}

function streamLabel(broadcast: YouTubeBroadcast): string {
  if (!broadcast.bound_stream_id) return 'Nicht zugeordnet';
  const parts = [STREAM_STATUS_LABELS[broadcast.stream_status ?? ''] ?? broadcast.stream_status ?? '–'];
  const health = broadcast.stream_health ? HEALTH_LABELS[broadcast.stream_health] : '';
  if (health) parts.push(health);
  return parts.join(' · ');
}

defineProps<{
  connected: boolean;
  broadcasts: YouTubeBroadcast[];
  broadcastsLoading: boolean;
  broadcastsError: string;
  broadcastsFetchedAt: string | null;
  actingId: string | null;
  uploadingThumbnailId: string | null;
}>();

const emit = defineEmits<{
  (e: 'triggerThumbnail', broadcast: YouTubeBroadcast): void;
  (e: 'applyAutoSlate', broadcast: YouTubeBroadcast): void;
  (e: 'assignToRelay', broadcast: YouTubeBroadcast): void;
  (e: 'start', broadcast: YouTubeBroadcast): void;
  (e: 'complete', broadcast: YouTubeBroadcast): void;
  (e: 'publish', broadcast: YouTubeBroadcast): void;
  (e: 'edit', broadcast: YouTubeBroadcast): void;
  (e: 'remove', broadcast: YouTubeBroadcast): void;
  (e: 'openConnection'): void;
}>();
</script>

<template>
  <div v-if="!connected" class="card empty">
    <p>Bitte verbinde zuerst ein YouTube-Konto unter „Verbindung &amp; Key“, um Broadcasts und Live-Chat zu verwalten.</p>
    <button type="button" class="btn btn-primary btn-sm" @click="emit('openConnection')">
      Zu Verbindung &amp; Key
    </button>
  </div>

  <div v-else class="stack">
    <section class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Broadcasts</h2>
        </div>
        <span class="badge tone-neutral">
          {{ broadcastsLoading && broadcasts.length === 0 ? 'Lädt…' : `${broadcasts.length} Einträge` }}
        </span>
      </div>

      <div v-if="broadcastsError" class="alert alert-error" role="alert">
        {{ broadcastsError }}
      </div>

      <div v-else-if="broadcastsLoading && broadcasts.length === 0" class="empty">
        <span class="spinner spinner-lg" aria-hidden="true"></span>
        <p>Broadcasts werden geladen…</p>
      </div>

      <div v-else-if="broadcasts.length === 0" class="empty">
        <p>Keine Broadcasts gefunden.</p>
      </div>

      <div v-else class="table-wrap">
        <table class="data-table" role="table">
          <caption class="sr-only">YouTube-Broadcasts des verbundenen Kanals</caption>
          <thead>
            <tr role="row">
              <th scope="col" role="columnheader">Vorschau</th>
              <th scope="col" role="columnheader">Titel</th>
              <th scope="col" role="columnheader">Status</th>
              <th scope="col" role="columnheader">Sichtbarkeit</th>
              <th scope="col" role="columnheader">Geplant</th>
              <th scope="col" role="columnheader">Gebundener Ingest</th>
              <th scope="col" role="columnheader">Aktionen</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="broadcast in broadcasts" :key="broadcast.id" role="row">
              <td data-label="Vorschau" role="cell">
                <div
                  class="broadcast-thumb-box"
                  tabindex="0"
                  role="button"
                  :aria-label="`Thumbnail für ${broadcast.title} ändern`"
                  :title="broadcast.thumbnail_url ? 'Klicken zum Ändern des Thumbnails' : 'Klicken zum Hochladen eines Thumbnails'"
                  @click="emit('triggerThumbnail', broadcast)"
                  @keydown.enter.prevent="emit('triggerThumbnail', broadcast)"
                  @keydown.space.prevent="emit('triggerThumbnail', broadcast)"
                >
                  <img
                    v-if="broadcast.thumbnail_url"
                    :src="broadcast.thumbnail_url"
                    :alt="`Thumbnail für ${broadcast.title}`"
                    class="broadcast-thumb-img"
                  />
                  <div v-else class="broadcast-thumb-empty">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
                      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                      <circle cx="8.5" cy="8.5" r="1.5" />
                      <polyline points="21 15 16 10 5 21" />
                    </svg>
                    <span>Upload</span>
                  </div>
                  <span v-if="uploadingThumbnailId === broadcast.id" class="thumb-upload-overlay">
                    <span class="spinner spinner-sm" aria-hidden="true"></span>
                  </span>
                </div>
              </td>
              <td data-label="Titel" role="cell">
                <a :href="broadcast.watch_url" target="_blank" rel="noopener noreferrer">
                  {{ broadcast.title || broadcast.id }}
                </a>
                <span
                  class="badge badge-xs"
                  :class="broadcast.relay_managed ? 'tone-success' : 'tone-muted'"
                  :title="
                    broadcast.relay_managed
                      ? 'Von RELAY angelegt – Automatik erlaubt'
                      : 'In YouTube Studio/Quick Live angelegt – RELAY fasst ihn nicht automatisch an'
                  "
                >
                  {{ broadcast.relay_managed ? 'RELAY' : 'Extern' }}
                </span>
                <br />
                <small class="mono">{{ broadcast.id }}</small>
              </td>
              <td data-label="Status" role="cell">
                <span class="badge" :class="broadcastTone(broadcast.status)">
                  {{ broadcastStatusLabel(broadcast.status) }}
                </span>
              </td>
              <td data-label="Sichtbarkeit" role="cell">{{ privacyLabel(broadcast.privacy) }}</td>
              <td data-label="Geplant" role="cell">
                {{ formatDateTime(broadcast.scheduled_start) }}
              </td>
              <td data-label="Gebundener Ingest" role="cell">{{ streamLabel(broadcast) }}</td>
              <td data-label="Aktionen" role="cell">
                <div class="row-actions">
                  <button
                    v-if="['created', 'ready'].includes(broadcast.status)"
                    type="button"
                    class="btn btn-ghost btn-xs"
                    title="An den aktiven RELAY-Ingest binden"
                    :disabled="actingId !== null"
                    @click="emit('assignToRelay', broadcast)"
                  >
                    Ingest
                  </button>
                  <button
                    v-if="['created', 'ready', 'testing'].includes(broadcast.status)"
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :disabled="actingId !== null"
                    @click="emit('start', broadcast)"
                  >
                    <span
                      v-if="actingId === broadcast.id"
                      class="spinner"
                      aria-hidden="true"
                    ></span>
                    Live
                  </button>
                  <button
                    v-if="['live', 'testing'].includes(broadcast.status)"
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :disabled="actingId !== null"
                    @click="emit('complete', broadcast)"
                  >
                    Beenden
                  </button>
                  <button
                    v-if="broadcast.privacy !== 'public' && broadcast.status !== 'complete'"
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :disabled="actingId !== null"
                    @click="emit('publish', broadcast)"
                  >
                    Veröffentlichen
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    title="Vorschaubild (Thumbnail) hochladen"
                    :disabled="actingId !== null || uploadingThumbnailId !== null"
                    @click="emit('triggerThumbnail', broadcast)"
                  >
                    <span
                      v-if="uploadingThumbnailId === broadcast.id"
                      class="spinner"
                      aria-hidden="true"
                    ></span>
                    Thumbnail
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    title="AUTOLIVE-Slate-Thumbnail automatisch erzeugen und hochladen"
                    :disabled="actingId !== null || uploadingThumbnailId !== null"
                    @click="emit('applyAutoSlate', broadcast)"
                  >
                    AUTOLIVE-Slate
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :disabled="actingId !== null"
                    @click="emit('edit', broadcast)"
                  >
                    Bearbeiten
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    :disabled="actingId !== null"
                    @click="emit('remove', broadcast)"
                  >
                    Löschen
                  </button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
        <p v-if="broadcastsFetchedAt" class="muted small">
          Stand {{ formatDateTime(broadcastsFetchedAt) }} · wird 20 s zwischengespeichert
        </p>
      </div>
    </section>

    <YouTubeLiveChat :broadcasts="broadcasts" />
  </div>
</template>

<style scoped>
.broadcast-thumb-box {
  width: 72px;
  height: 40px;
  border-radius: var(--radius-sm, 3px);
  overflow: hidden;
  position: relative;
  background: var(--surface-3);
  border: 1px solid var(--border);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: border-color 0.15s ease, transform 0.15s ease;
}
.broadcast-thumb-box:hover,
.broadcast-thumb-box:focus-visible {
  border-color: var(--accent);
  outline: none;
}
.broadcast-thumb-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.broadcast-thumb-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: 8px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
}
.thumb-upload-overlay {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.6);
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
