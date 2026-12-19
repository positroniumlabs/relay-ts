<script setup lang="ts">
import type { AutomationNode, OverlayScene } from '@/src/api/types';
import { useStore } from '@/src/composables/useStore';

defineProps<{
  node: AutomationNode;
  workflowId: string | null;
  scenes: OverlayScene[];
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'save'): void;
  (e: 'delete', id: string): void;
}>();

const { store } = useStore();
</script>

<template>
      <aside class="node-drawer">
        <div class="drawer-head">
          <h3>{{ node.name }}</h3>
          <button type="button" class="btn-icon" @click="emit('close')">✕</button>
        </div>

        <div class="drawer-body">
          <div class="field">
            <label>Node-Name</label>
            <input v-model="node.name" type="text" @blur="emit('save')" />
          </div>

          <!-- Parameter Fields per Node Type -->
          <template v-if="node.type === 'trigger_stream_state'">
            <div class="field">
              <label>Ziel-Zustand</label>
              <select v-model="node.parameters.target_state" @change="emit('save')">
                <option value="">Jeder Wechsel</option>
                <option value="live">Live (Stream gestartet)</option>
                <option value="paused">Paused (Pausenscreen)</option>
                <option value="reconnecting">Reconnecting</option>
                <option value="error">Error / Quell-Ausfall</option>
                <option value="idle">Idle (Beendet)</option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'trigger_streamer_status'">
            <div class="field">
              <label>Streamer (leer = alle)</label>
              <select v-model="node.parameters.streamer_id" @change="emit('save')">
                <option value="">Alle Streamer</option>
                <option v-for="s in store.streamers" :key="s.id" :value="s.id">
                  {{ s.name }} (@{{ s.tiktok }})
                </option>
              </select>
            </div>
            <div class="field">
              <label>Status-Wechsel</label>
              <select v-model="node.parameters.target_status" @change="emit('save')">
                <option value="online">Geht Online</option>
                <option value="offline">Geht Offline</option>
                <option value="any">Jeder Wechsel</option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'trigger_vital_threshold'">
            <div class="field">
              <label>Metrik</label>
              <select v-model="node.parameters.metric" @change="emit('save')">
                <option value="sink_bitrate_kbps">Sink-Bitrate (kbps)</option>
                <option value="source_bitrate_kbps">Quell-Bitrate (kbps)</option>
                <option value="buffer_seconds">Relay-Buffer (s)</option>
                <option value="watchdog_stalls">Watchdog-Stalls</option>
                <option value="sink_dts_errors">Sink DTS-Fehler</option>
              </select>
            </div>
            <div class="field">
              <label>Operator</label>
              <select v-model="node.parameters.operator" @change="emit('save')">
                <option value="lt">Kleiner als (&lt;)</option>
                <option value="lte">Kleiner gleich (&le;)</option>
                <option value="gt">Größer als (&gt;)</option>
                <option value="gte">Größer gleich (&ge;)</option>
              </select>
            </div>
            <div class="field">
              <label>Schwellwert</label>
              <input
                v-model.number="node.parameters.threshold"
                type="number"
                placeholder="500"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'trigger_chat_event'">
            <div class="field">
              <label>Keyword (optional)</label>
              <input
                v-model="node.parameters.keyword"
                type="text"
                placeholder="z. B. !pause"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Benutzer (optional)</label>
              <input
                v-model="node.parameters.user"
                type="text"
                placeholder="Mod-Name"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'trigger_gift'">
            <div class="field">
              <label>Mindest-Coins</label>
              <input
                v-model.number="node.parameters.min_coins"
                type="number"
                min="1"
                placeholder="1"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Streamer-Handle (optional)</label>
              <input
                v-model="node.parameters.streamer"
                type="text"
                placeholder="z. B. semi_mf"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Geschenkname enthält (optional)</label>
              <input
                v-model="node.parameters.gift"
                type="text"
                placeholder="z. B. Galaxy"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'trigger_schedule'">
            <div class="field">
              <label>Uhrzeit (HH:MM, optional)</label>
              <input
                v-model="node.parameters.time"
                type="text"
                placeholder="20:00"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Oder Intervall (Minuten, optional)</label>
              <input
                v-model.number="node.parameters.interval_minutes"
                type="number"
                min="0"
                placeholder="0"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Zeitzone</label>
              <input
                v-model="node.parameters.timezone"
                type="text"
                placeholder="Europe/Berlin"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'trigger_webhook'">
            <div class="field">
              <label>Webhook-Pfad (POST)</label>
              <input
                type="text"
                readonly
                :value="workflowId ? `/api/automations/${workflowId}/webhook` : ''"
              />
            </div>
            <div class="field">
              <label>Secret (Header x-webhook-secret, optional)</label>
              <input
                v-model="node.parameters.secret"
                type="text"
                placeholder="Optionales Secret"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'flow_cooldown'">
            <div class="field">
              <label>Cooldown-Dauer (Sekunden)</label>
              <input
                v-model.number="node.parameters.seconds"
                type="number"
                min="1"
                max="3600"
                placeholder="60"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'flow_delay'">
            <div class="field">
              <label>Verzögerung (Sekunden, max. 30)</label>
              <input
                v-model.number="node.parameters.seconds"
                type="number"
                min="1"
                max="30"
                placeholder="3"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'flow_condition'">
            <div class="field">
              <label>Bedingungsfeld</label>
              <select v-model="node.parameters.field" @change="emit('save')">
                <option value="state">Stream-Zustand (state)</option>
                <option value="active_streamer">Aktiver Streamer (ID)</option>
                <option value="sink_running">Sink aktiv (true/false)</option>
                <option value="streamer_online">Streamer online (true/false)</option>
                <option value="time_range">Zeitfenster (HH:MM-HH:MM)</option>
                <option value="program_current">Programm-Slot aktuell</option>
                <option value="program_next">Programm-Slot nächster</option>
                <option value="program_next_time">Nächster Slot Startzeit</option>
                <option value="program_filler_active">Programm-Filler aktiv (true/false)</option>
                <option value="program_mode">Programm-Modus (slot/fallback/filler/idle)</option>
              </select>
            </div>
            <div v-if="node.parameters.field === 'streamer_online'" class="field">
              <label>Streamer-ID</label>
              <input
                v-model="node.parameters.streamer_id"
                type="text"
                placeholder="z. B. alice"
                @blur="emit('save')"
              />
            </div>
            <div v-if="node.parameters.field === 'time_range'" class="field">
              <label>Zeitzone</label>
              <input
                v-model="node.parameters.timezone"
                type="text"
                placeholder="Europe/Berlin"
                @blur="emit('save')"
              />
            </div>
            <div v-if="node.parameters.field !== 'time_range'" class="field">
              <label>Operator</label>
              <select v-model="node.parameters.operator" @change="emit('save')">
                <option value="equals">Gleich (equals)</option>
                <option value="not_equals">Ungleich (not_equals)</option>
                <option value="contains">Enthält (contains)</option>
                <option value="not_contains">Enthält nicht (not_contains)</option>
                <option value="is_empty">Leer (is_empty)</option>
                <option value="not_empty">Nicht leer (not_empty)</option>
              </select>
            </div>
            <div
              v-if="
                node.parameters.operator !== 'is_empty' &&
                node.parameters.operator !== 'not_empty'
              "
              class="field"
            >
              <label>
                {{ node.parameters.field === 'time_range' ? 'Zeitfenster' : 'Vergleichswert' }}
              </label>
              <input
                v-model="node.parameters.value"
                type="text"
                :placeholder="
                  node.parameters.field === 'time_range'
                    ? 'z. B. 22:00-06:00'
                    : 'z. B. live'
                "
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'action_queue_item'">
            <div class="field">
              <label>Kanal / Datei</label>
              <input
                v-model="node.parameters.channel"
                type="text"
                placeholder="file:intro.mp4 oder Streamer-ID"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Modus</label>
              <select v-model="node.parameters.mode" @change="emit('save')">
                <option value="now">Sofort abspielen (now)</option>
                <option value="next">Als Nächstes (next)</option>
                <option value="end">Ans Ende (end)</option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_overlay_scene'">
            <div class="field">
              <label>Overlay-Szene</label>
              <select v-model="node.parameters.scene_id" @change="emit('save')">
                <option value="">Szene wählen…</option>
                <option v-for="sc in scenes" :key="sc.id" :value="sc.id">
                  {{ sc.name }}
                </option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_overlay_layer'">
            <div class="field">
              <label>Ebenen-ID</label>
              <input
                v-model="node.parameters.layer_id"
                type="text"
                placeholder="z. B. coin-goal"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Text (optional)</label>
              <input
                v-model="node.parameters.text"
                type="text"
                placeholder="Neuer Text oder {{coins}}"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Goal-Delta (optional)</label>
              <input
                v-model.number="node.parameters.goal_delta"
                type="number"
                placeholder="z. B. 100"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'action_send_chat'">
            <div class="field">
              <label>Absender</label>
              <input
                v-model="node.parameters.user"
                type="text"
                placeholder="RELAY"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Nachricht</label>
              <textarea
                :value="String(node.parameters.text ?? '')"
                rows="3"
                placeholder="Willkommen im Stream!"
                @input="node.parameters.text = ($event.target as HTMLTextAreaElement).value"
                @blur="emit('save')"
              ></textarea>
            </div>
          </template>

          <template v-else-if="node.type === 'action_screen'">
            <div class="field">
              <label>Screen-Typ</label>
              <select v-model="node.parameters.screen" @change="emit('save')">
                <option value="pause">Pausenscreen</option>
                <option value="startup">Startbildschirm</option>
              </select>
            </div>
            <div class="field">
              <label>Aktion</label>
              <select v-model="node.parameters.action" @change="emit('save')">
                <option value="start">Einblenden / Starten</option>
                <option value="stop">Ausblenden / Stoppen</option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_switch_streamer'">
            <div class="field">
              <label>Streamer auswählen</label>
              <select v-model="node.parameters.streamer_id" @change="emit('save')">
                <option v-for="s in store.streamers" :key="s.id" :value="s.id">
                  {{ s.name }} (@{{ s.tiktok }})
                </option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_start_playlist'">
            <div class="field">
              <label>Playlist auswählen</label>
              <select v-model="node.parameters.playlist_id" @change="emit('save')">
                <option v-for="p in store.playlists" :key="p.id" :value="p.id">
                  {{ p.name }}
                </option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_telegram'">
            <div class="field">
              <label>Benachrichtigungstext</label>
              <textarea
                :value="String(node.parameters.text ?? '')"
                rows="3"
                placeholder="Alarm: Streamer offline!"
                @input="node.parameters.text = ($event.target as HTMLTextAreaElement).value"
                @blur="emit('save')"
              ></textarea>
            </div>
            <label class="checkbox-field">
              <input
                type="checkbox"
                :checked="Boolean(node.parameters.silent)"
                @change="
                  node.parameters.silent = ($event.target as HTMLInputElement).checked;
                  emit('save');
                "
              />
              <span>Stille Benachrichtigung (ohne Ton)</span>
            </label>
            <label class="checkbox-field">
              <input
                type="checkbox"
                :checked="Boolean(node.parameters.with_preview)"
                @change="
                  node.parameters.with_preview = ($event.target as HTMLInputElement).checked;
                  emit('save');
                "
              />
              <span>Live-Vorschau-Foto anhängen</span>
            </label>
          </template>

          <template v-else-if="node.type === 'action_webhook'">
            <div class="field">
              <label>Ziel-URL (POST)</label>
              <input
                v-model="node.parameters.url"
                type="url"
                placeholder="https://discord.com/api/webhooks/..."
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Payload Message</label>
              <input
                v-model="node.parameters.message"
                type="text"
                placeholder="Streamer offline gegangen"
                @blur="emit('save')"
              />
            </div>
          </template>

          <template v-else-if="node.type === 'action_youtube_create_broadcast'">
            <div class="field">
              <label>Titel</label>
              <input
                v-model="node.parameters.title"
                type="text"
                placeholder="z. B. Gaming Live"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Beschreibung (optional)</label>
              <textarea
                :value="String(node.parameters.description ?? '')"
                rows="3"
                placeholder="Sendungsinhalte, Links, Credits"
                @input="node.parameters.description = ($event.target as HTMLTextAreaElement).value"
                @blur="emit('save')"
              ></textarea>
            </div>
            <div class="field">
              <label>Sichtbarkeit</label>
              <select v-model="node.parameters.privacy" @change="emit('save')">
                <option value="">Standard (Einstellungen)</option>
                <option value="public">Öffentlich</option>
                <option value="unlisted">Nicht gelistet</option>
                <option value="private">Privat</option>
              </select>
            </div>
            <div class="field">
              <label>Geplanter Start (in Minuten)</label>
              <input
                v-model.number="node.parameters.start_in_minutes"
                type="number"
                min="0"
                placeholder="0"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Ingest / Streamer</label>
              <select v-model="node.parameters.streamer_id" @change="emit('save')">
                <option value="">RELAY-Ingest (aktiver / bevorzugter Streamer)</option>
                <option v-for="s in store.streamers" :key="s.id" :value="s.id">
                  {{ s.name }} (@{{ s.tiktok }})
                </option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_youtube_go_live'">
            <div class="field">
              <label>Broadcast-ID (leer = ID aus Erstellen-Node)</label>
              <input
                v-model="node.parameters.broadcast_id"
                type="text"
                placeholder="Von vorheriger Erstellen-Node übernommen"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Status</label>
              <select v-model="node.parameters.transition" @change="emit('save')">
                <option value="live">Live schalten</option>
                <option value="complete">Beenden (complete)</option>
              </select>
            </div>
          </template>

          <div class="drawer-actions">
            <button
              type="button"
              class="btn btn-danger btn-sm"
              @click="emit('delete', node.id)"
            >
              Node löschen
            </button>
          </div>
        </div>
      </aside>
</template>

<style scoped>
.node-drawer {
  position: absolute;
  top: 0;
  right: 0;
  width: min(320px, 100%);
  height: 100%;
  background: var(--glass-bg-strong);
  backdrop-filter: blur(var(--glass-blur));
  -webkit-backdrop-filter: blur(var(--glass-blur));
  border-left: 1px solid var(--glass-border);
  padding: 20px;
  overflow-y: auto;
  z-index: 20;
  box-shadow: var(--elev-3);
}
.drawer-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 20px;
}
.drawer-head h3 {
  font-size: 16px;
  font-weight: 700;
  color: var(--text-strong);
  margin: 0;
}
.btn-icon {
  background: transparent;
  border: none;
  color: var(--text-muted);
  font-size: 16px;
  cursor: pointer;
}

.drawer-body .field {
  margin-bottom: 16px;
}
.drawer-actions {
  margin-top: 24px;
  border-top: 1px solid var(--border);
  padding-top: 16px;
}
</style>
