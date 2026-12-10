<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { YouTubeStatus } from '@/src/api/types';
import ToggleField from '@/src/components/ToggleField.vue';
import { formatDateTime } from '@/src/utils/format';

const BACKUP_RTMP_URL = 'rtmp://b.rtmp.youtube.com/live2';
const CUSTOM_CHOICE = 'custom';

const props = defineProps<{
  status: YouTubeStatus;
  connected: boolean;
  accountLabel: string;
  connecting: boolean;
  disconnecting: boolean;
  globalKeyEnabled: boolean;
  globalKeySet: boolean;
  globalKeyInput: string;
  globalKeyTitleTemplate: string;
  youtubeRtmpUrl: string;
  globalKeySaving: boolean;
}>();

const emit = defineEmits<{
  (e: 'connect'): void;
  (e: 'disconnect'): void;
  (e: 'update:globalKeyEnabled', value: boolean): void;
  (e: 'update:globalKeyInput', value: string): void;
  (e: 'update:globalKeyTitleTemplate', value: string): void;
  (e: 'update:youtubeRtmpUrl', value: string): void;
  (e: 'saveGlobalKey', opts?: { clearKey?: boolean; enabled?: boolean }): void;
}>();

const customEndpoint = ref(false);
watch(
  () => props.youtubeRtmpUrl,
  (url) => {
    const value = url.trim();
    customEndpoint.value = value !== '' && value !== BACKUP_RTMP_URL;
  },
  { immediate: true },
);

const endpointChoice = computed(() =>
  customEndpoint.value ? CUSTOM_CHOICE : props.youtubeRtmpUrl,
);

function setEndpointChoice(event: Event): void {
  const choice = (event.target as HTMLSelectElement).value;
  if (choice === CUSTOM_CHOICE) {
    customEndpoint.value = true;
    emit('update:youtubeRtmpUrl', '');
  } else {
    customEndpoint.value = false;
    emit('update:youtubeRtmpUrl', choice);
  }
}
</script>

<template>
  <div class="stack">
    <section v-if="!status.configured" class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Google-Client fehlt</h2>
          <p class="card-sub">Ohne Client ist keine Verbindung möglich.</p>
        </div>
        <span class="badge tone-warning">Nicht konfiguriert</span>
      </div>
      <div class="stack">
        <p class="muted">
          Trage in <code>.env</code> <code>GOOGLE_CLIENT_ID</code>,
          <code>GOOGLE_CLIENT_SECRET</code> und <code>GOOGLE_REDIRECT_URI</code> ein und starte
          RELAY neu. Die Redirect-URI muss im Google-Client exakt hinterlegt sein.
        </p>
      </div>
    </section>

    <section v-else class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Verbindung</h2>
          <p class="card-sub">Ein YouTube-Konto pro Instanz.</p>
        </div>
        <span class="badge" :class="connected ? 'tone-success' : 'tone-neutral'">
          {{ connected ? 'Verbunden' : 'Nicht verbunden' }}
        </span>
      </div>

      <dl v-if="connected" class="settings-summary">
        <div>
          <dt>Kanal</dt>
          <dd>{{ accountLabel }}</dd>
        </div>
        <div v-if="status.account.channel_id">
          <dt>Kanal-ID</dt>
          <dd class="mono">{{ status.account.channel_id }}</dd>
        </div>
        <div>
          <dt>Verbunden seit</dt>
          <dd>{{ formatDateTime(status.connected_at) }}</dd>
        </div>
        <div>
          <dt>Zugriff gültig bis</dt>
          <dd>{{ formatDateTime(status.expires_at) }}</dd>
        </div>
        <div>
          <dt>Berechtigungen</dt>
          <dd class="mono small">{{ status.scopes.join(' ') || '–' }}</dd>
        </div>
      </dl>

      <p v-else class="muted">
        Konto des YouTube-Kanals verbinden. Der Zugriff lässt sich jederzeit widerrufen.
      </p>

      <div class="live-preview-actions">
        <button
          v-if="!connected"
          type="button"
          class="btn btn-primary"
          :disabled="connecting"
          @click="emit('connect')"
        >
          <span v-if="connecting" class="spinner" aria-hidden="true"></span>
          Konto verbinden
        </button>
        <button
          v-else
          type="button"
          class="btn btn-ghost"
          :disabled="disconnecting"
          @click="emit('disconnect')"
        >
          <span v-if="disconnecting" class="spinner" aria-hidden="true"></span>
          Verbindung trennen
        </button>
        <button v-if="connected" type="button" class="btn btn-ghost" @click="emit('connect')">
          Erneut verbinden
        </button>
      </div>
    </section>

    <section id="settings-title" class="card" tabindex="-1">
      <div class="card-head">
        <div>
          <h2 class="card-title">Stream-Key, Titel-Fallback &amp; RTMP-Ingest</h2>
          <p class="card-sub">
            Globaler Stream-Key (Override oder Fallback) sowie YouTube-Ingest-Server.
          </p>
        </div>
        <span
          class="badge"
          :class="
            globalKeyEnabled && globalKeySet
              ? 'tone-success'
              : globalKeySet
                ? 'tone-info'
                : 'tone-neutral'
          "
        >
          {{
            globalKeyEnabled && globalKeySet
              ? 'Override aktiv'
              : globalKeySet
                ? 'Fallback-Key gesetzt'
                : 'Individuelle Keys'
          }}
        </span>
      </div>

      <div class="stack">
        <ToggleField
          :model-value="globalKeyEnabled"
          label="Globalen Stream-Key erzwingen"
          description="Überschreibt alle individuellen Streamer-Keys mit dem globalen YouTube-Key."
          :disabled="globalKeySaving"
          @update:model-value="
            emit('update:globalKeyEnabled', $event);
            emit('saveGlobalKey', { enabled: $event });
          "
        />

        <div class="settings-grid">
          <div class="field">
            <label for="yt-global-stream-key">Globaler YouTube-Stream-Key</label>
            <div class="input-badge-row">
              <input
                id="yt-global-stream-key"
                :value="globalKeyInput"
                type="password"
                maxlength="300"
                autocomplete="new-password"
                :placeholder="
                  globalKeySet
                    ? 'Gespeichert – zum Ändern neuen Key eingeben'
                    : 'xxxx-xxxx-xxxx-xxxx-xxxx'
                "
                :disabled="globalKeySaving"
                @input="emit('update:globalKeyInput', ($event.target as HTMLInputElement).value)"
                @keydown.enter.prevent="globalKeyInput.trim() && emit('saveGlobalKey')"
              />
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                :disabled="globalKeySaving || !globalKeyInput.trim()"
                @click="emit('saveGlobalKey')"
              >
                <span v-if="globalKeySaving" class="spinner" aria-hidden="true"></span>
                Key speichern
              </button>
              <button
                v-if="globalKeySet"
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="globalKeySaving"
                @click="emit('saveGlobalKey', { clearKey: true })"
              >
                Löschen
              </button>
            </div>
            <p class="field-hint">
              Ist „erzwingen“ aus, dient ein gesetzter Key als Fallback für Streamer ohne eigenen Key.
            </p>
          </div>

          <div class="field">
            <label for="yt-fallback-title">Fallback-Titelvorlage</label>
            <input
              id="yt-fallback-title"
              :value="globalKeyTitleTemplate"
              type="text"
              maxlength="200"
              placeholder="{name} – LIVE"
              @input="emit('update:globalKeyTitleTemplate', ($event.target as HTMLInputElement).value)"
            />
            <p class="field-hint">
              Wird genutzt, falls kein Broadcast-Baukasten aktiv ist. Platzhalter:
              <code>{name}</code>, <code>{handle}</code>, <code>{title}</code>.
            </p>
          </div>

          <div class="field">
            <label for="yt-rtmp-endpoint">YouTube-RTMP-Endpoint</label>
            <select
              id="yt-rtmp-endpoint"
              :value="endpointChoice"
              @change="setEndpointChoice"
            >
              <option value="">Standard (Primary / Server-Default)</option>
              <option :value="BACKUP_RTMP_URL">YouTube Backup (b.rtmp.youtube.com)</option>
              <option value="custom">Eigene RTMP-/RTMPS-URL</option>
            </select>
            <input
              v-if="customEndpoint"
              :value="youtubeRtmpUrl"
              type="url"
              maxlength="500"
              placeholder="rtmp://a.rtmp.youtube.com/live2"
              spellcheck="false"
              style="margin-top: 8px"
              @input="emit('update:youtubeRtmpUrl', ($event.target as HTMLInputElement).value)"
            />
            <p class="field-hint">
              Wechsel auf Backup oder benutzerdefinierte URL erfordert einen kurzen Sink-Neustart.
            </p>
          </div>
        </div>

        <div class="row-actions" style="justify-content: flex-end">
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="globalKeySaving"
            @click="emit('saveGlobalKey')"
          >
            <span v-if="globalKeySaving" class="spinner" aria-hidden="true"></span>
            Ingest &amp; Vorlage speichern
          </button>
        </div>
      </div>
    </section>
  </div>
</template>
