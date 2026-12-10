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

          <template v-else-if="node.type === 'trigger_youtube_broadcast'">
            <div class="field">
              <label>YouTube-Event</label>
              <select v-model="node.parameters.event" @change="emit('save')">
                <option value="">Alle Autopilot/Broadcast-Events</option>
                <option value="broadcast_created">Broadcast erstellt</option>
                <option value="went_live">Live geschaltet</option>
                <option value="metadata_updated">Metadaten aktualisiert</option>
                <option value="rotated">Broadcast rotiert</option>
                <option value="completed">Broadcast beendet</option>
                <option value="proposal_created">Assist-Vorschlag erstellt</option>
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
              <label>Status-Feld</label>
              <select v-model="node.parameters.field" @change="emit('save')">
                <option value="state">Stream-Zustand (state)</option>
                <option value="active_streamer">Aktiver Streamer (ID)</option>
                <option value="sink_running">Sink aktiv (true/false)</option>
              </select>
            </div>
            <div class="field">
              <label>Operator</label>
              <select v-model="node.parameters.operator" @change="emit('save')">
                <option value="equals">Gleich (equals)</option>
                <option value="not_equals">Ungleich (not_equals)</option>
                <option value="contains">Enthält (contains)</option>
              </select>
            </div>
            <div class="field">
              <label>Vergleichswert</label>
              <input
                v-model="node.parameters.value"
                type="text"
                placeholder="z. B. live"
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

          <template v-else-if="node.type === 'action_youtube_update_broadcast'">
            <div class="field">
              <label>Broadcast-ID (leer = aus Kontext)</label>
              <input
                v-model="node.parameters.broadcast_id"
                type="text"
                placeholder="{{broadcast_id}}"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Neuer Titel (optional, unterstützt Kontext-Variablen)</label>
              <input
                v-model="node.parameters.title"
                type="text"
                placeholder="{{streamer.name}} – LIVE"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Beschreibung (optional)</label>
              <textarea
                :value="String(node.parameters.description ?? '')"
                rows="3"
                @input="node.parameters.description = ($event.target as HTMLTextAreaElement).value"
                @blur="emit('save')"
              ></textarea>
            </div>
            <div class="field">
              <label>Sichtbarkeit</label>
              <select v-model="node.parameters.privacy" @change="emit('save')">
                <option value="">Unverändert</option>
                <option value="public">Öffentlich</option>
                <option value="unlisted">Nicht gelistet</option>
                <option value="private">Privat</option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_youtube_set_thumbnail'">
            <div class="field">
              <label>Broadcast-ID (leer = aus Kontext)</label>
              <input
                v-model="node.parameters.broadcast_id"
                type="text"
                placeholder="{{broadcast_id}}"
                @blur="emit('save')"
              />
            </div>
            <div class="field">
              <label>Thumbnail-Quelle</label>
              <select v-model="node.parameters.source" @change="emit('save')">
                <option value="overlay_preview">Overlay-Canvas Snapshot</option>
                <option value="pause_slate">Generiertes Titel-Slate</option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_youtube_autopilot'">
            <div class="field">
              <label>Autopilot-Aktion</label>
              <select v-model="node.parameters.action" @change="emit('save')">
                <option value="evaluate_now">Sofort auswerten</option>
                <option value="autopilot">Modus: AUTOPILOT aktivieren</option>
                <option value="assist">Modus: ASSIST (Freigabe) aktivieren</option>
                <option value="off">Modus: AUS</option>
              </select>
            </div>
          </template>

          <template v-else-if="node.type === 'action_ai_generate_metadata'">
            <div class="field">
              <label>Themen-Hinweis (optional)</label>
              <input
                v-model="node.parameters.topic_hint"
                type="text"
                placeholder="z. B. Abend-Show / Gaming-Turnier"
                @blur="emit('save')"
              />
              <p class="field-hint">
                Schreibt <code>broadcast_title</code> &amp; <code>broadcast_description</code> in den Workflow-Kontext (mit deterministischem Fallback).
              </p>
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
