<script setup lang="ts">
import type {
  BroadcastTemplateSettings,
  OnlineSettings,
  Streamer,
  YouTubeStatus,
} from '@/src/api/types';
import AutoLiveControl from '@/src/components/AutoLiveControl.vue';
import BroadcastTemplateBuilder from '@/src/components/BroadcastTemplateBuilder.vue';
import ToggleField from '@/src/components/ToggleField.vue';

export interface YouTubeAutomationPatch {
  mode?: 'off' | 'relay_only' | 'all';
  auto_start?: boolean;
  auto_stop?: boolean;
  auto_create_broadcast?: boolean;
  metadata_update_mode?: 'on_streamer_change' | 'always_on_start' | 'off';
  metadata_time_mode?: 'broadcast_start' | 'switch_time';
  metadata_preserve_live_on_reconnect?: boolean;
  metadata_update_cooldown_seconds?: number;
  auto_thumbnail?: boolean;
  auto_thumbnail_on_switch?: boolean;
  metadata_daily_credit_limit?: number;
  default_privacy?: 'public' | 'unlisted' | 'private';
  default_dvr?: boolean;
}

defineProps<{
  connected: boolean;
  automation: YouTubeStatus['automation'];
  onlineSettings: OnlineSettings | null;
  preferredAutoMode: 'off' | 'idle_only' | 'takeover';
  preemptHigherPriority: boolean;
  preferredSaving: boolean;
  automationSaving: boolean;
  templateSaving: boolean;
  broadcastTemplate: BroadcastTemplateSettings;
  streamers: Streamer[];
  metadataCooldownSeconds: number;
  metadataDailyCreditLimit: number;
}>();

const emit = defineEmits<{
  (e: 'update:preferredAutoMode', value: 'off' | 'idle_only' | 'takeover'): void;
  (e: 'update:broadcastTemplate', value: BroadcastTemplateSettings): void;
  (e: 'update:metadataCooldownSeconds', value: number): void;
  (e: 'update:metadataDailyCreditLimit', value: number): void;
  (e: 'savePreferredAutoMode', mode: 'off' | 'idle_only' | 'takeover', preempt?: boolean): void;
  (e: 'saveAutomation', patch: YouTubeAutomationPatch): void;
  (e: 'saveBroadcastTemplate'): void;
  (e: 'openConnection'): void;
}>();
</script>

<template>
  <div v-if="!connected" class="card empty">
    <p>Bitte verbinde zuerst ein YouTube-Konto unter „Verbindung &amp; Key“, um Auto-Live und Baukasten zu konfigurieren.</p>
    <button type="button" class="btn btn-primary btn-sm" @click="emit('openConnection')">
      Zu Verbindung &amp; Key
    </button>
  </div>

  <div v-else class="stack">
    <section class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Automatik &amp; Auto-Live</h2>
        </div>
        <div class="row-actions">
          <AutoLiveControl />
          <span
            class="badge"
            :class="
              automation.mode === 'off'
                ? 'tone-muted'
                : preferredAutoMode !== 'off' && automation.auto_create_broadcast
                  ? 'tone-info'
                  : 'tone-success'
            "
          >
            {{
              automation.mode === 'off'
                ? 'Aus'
                : preferredAutoMode === 'idle_only' && automation.auto_create_broadcast
                  ? 'Auto-Live (Idle)'
                  : automation.mode === 'all'
                    ? 'Alle'
                    : 'Nur RELAY'
            }}
          </span>
        </div>
      </div>

      <div class="settings-grid">
        <div class="field">
          <label for="yt-preferred-mode">Bevorzugte Streamer Auto-Start</label>
          <select
            id="yt-preferred-mode"
            :value="preferredAutoMode"
            :disabled="preferredSaving || !onlineSettings"
            @change="
              const mode = ($event.target as HTMLSelectElement).value as 'off' | 'idle_only' | 'takeover';
              emit('update:preferredAutoMode', mode);
              emit('savePreferredAutoMode', mode);
            "
          >
            <option value="off">Aus – nur manuell starten</option>
            <option value="idle_only">Nur starten, wenn kein Stream läuft (Idle-Only)</option>
            <option value="takeover">Laufenden Stream übernehmen (Takeover)</option>
          </select>
          <p class="field-hint">
            „Idle-Only“ überwacht bevorzugte Streamer und startet sie nur bei reinem Idle.
          </p>
        </div>

        <div class="field">
          <label for="yt-automation-mode">Broadcast-Modus</label>
          <select
            id="yt-automation-mode"
            :value="automation.mode"
            :disabled="automationSaving"
            @change="
              emit('saveAutomation', {
                mode: ($event.target as HTMLSelectElement).value as 'off' | 'relay_only' | 'all',
              })
            "
          >
            <option value="off">Aus – nur manuell</option>
            <option value="relay_only">Nur RELAY-Broadcasts (empfohlen)</option>
            <option value="all">Alle Broadcasts am Ingest</option>
          </select>
          <p class="field-hint">
            „Alle“ umfasst auch in YouTube Studio erzeugte Broadcasts (Quick Live).
          </p>
        </div>

        <ToggleField
          :model-value="Boolean(automation.auto_create_broadcast)"
          label="YouTube-Live automatisch erstellen"
          description="Legt beim Streamstart einen Broadcast an, falls noch keiner existiert."
          :disabled="automationSaving || automation.mode === 'off'"
          @update:model-value="emit('saveAutomation', { auto_create_broadcast: $event })"
        />

        <ToggleField
          :model-value="automation.auto_start"
          label="Automatisch live schalten"
          description="Nach dem Sink-Start."
          :disabled="automationSaving || automation.mode === 'off'"
          @update:model-value="emit('saveAutomation', { auto_start: $event })"
        />

        <ToggleField
          :model-value="automation.auto_stop"
          label="Automatisch beenden"
          description="Nach Offline-Pause (pause.max_minutes) bzw. Stop."
          :disabled="automationSaving || automation.mode === 'off'"
          @update:model-value="emit('saveAutomation', { auto_stop: $event })"
        />

        <ToggleField
          :model-value="preemptHigherPriority"
          label="Höhere Priorität übernimmt"
          description="Laufenden Auto-Live wechseln, wenn ein bevorzugter Streamer mit kleinerer Prio-Zahl online geht."
          :disabled="preferredSaving || !onlineSettings || preferredAutoMode === 'off'"
          @update:model-value="emit('savePreferredAutoMode', preferredAutoMode, $event)"
        />

        <div class="field">
          <label for="yt-meta-update-mode">Titel-Update-Verhalten</label>
          <select
            id="yt-meta-update-mode"
            :value="automation.metadata_update_mode"
            :disabled="automationSaving || automation.mode === 'off'"
            @change="
              emit('saveAutomation', {
                metadata_update_mode: ($event.target as HTMLSelectElement).value as
                  | 'on_streamer_change'
                  | 'always_on_start'
                  | 'off',
              })
            "
          >
            <option value="on_streamer_change">Nur bei echtem Streamer-Wechsel (empfohlen)</option>
            <option value="always_on_start">Bei jedem Stream-Start &amp; Wechsel</option>
            <option value="off">Aus – Titel nie automatisch ändern</option>
          </select>
          <p class="field-hint">
            „Nur bei echtem Streamer-Wechsel“ ignoriert Reconnects, Pausen und Dienst-Neustarts desselben Streamers (0 Credits).
          </p>
        </div>

        <div class="field">
          <label for="yt-meta-time-mode">Uhrzeit / Datum ({time}, {date})</label>
          <select
            id="yt-meta-time-mode"
            :value="automation.metadata_time_mode"
            :disabled="automationSaving || automation.mode === 'off' || automation.metadata_update_mode === 'off'"
            @change="
              emit('saveAutomation', {
                metadata_time_mode: ($event.target as HTMLSelectElement).value as
                  | 'broadcast_start'
                  | 'switch_time',
              })
            "
          >
            <option value="broadcast_start">Auf Broadcast-Startzeit einfrieren (kein Uhrzeit-Sprung)</option>
            <option value="switch_time">Aktuelle Uhrzeit bei echtem Wechsel setzen</option>
          </select>
          <p class="field-hint">
            Verhindert, dass bestehende Titel/Beschreibungen nachträglich auf eine neue Uhrzeit umgeschrieben werden.
          </p>
        </div>

        <ToggleField
          :model-value="automation.metadata_preserve_live_on_reconnect"
          label="Laufenden Stream bei Reconnect schützen"
          description="Lässt Titel &amp; Beschreibung eines bereits laufenden YouTube-Lives beim Reconnect/Restart unberührt."
          :disabled="automationSaving || automation.mode === 'off' || automation.metadata_update_mode === 'off'"
          @update:model-value="emit('saveAutomation', { metadata_preserve_live_on_reconnect: $event })"
        />

        <ToggleField
          :model-value="automation.auto_thumbnail"
          label="AUTOLIVE-Thumbnail generieren"
          description="Rendert automatisch ein 1280×720 AUTOLIVE-Slate beim Broadcast-Start."
          :disabled="automationSaving || automation.mode === 'off'"
          @update:model-value="emit('saveAutomation', { auto_thumbnail: $event })"
        />

        <ToggleField
          :model-value="automation.auto_thumbnail_on_switch"
          label="Thumbnail bei Wechsel aktualisieren"
          description="Erneuert auch beim Streamer-Wechsel das AUTOLIVE-Thumbnail (+50 Credits)."
          :disabled="automationSaving || automation.mode === 'off' || !automation.auto_thumbnail"
          @update:model-value="emit('saveAutomation', { auto_thumbnail_on_switch: $event })"
        />

        <div class="field">
          <label for="yt-default-privacy">Standard-Sichtbarkeit (Auto-Create)</label>
          <select
            id="yt-default-privacy"
            :value="automation.default_privacy"
            :disabled="automationSaving || automation.mode === 'off'"
            @change="
              emit('saveAutomation', {
                default_privacy: ($event.target as HTMLSelectElement).value as
                  | 'public'
                  | 'unlisted'
                  | 'private',
              })
            "
          >
            <option value="unlisted">Nicht gelistet</option>
            <option value="public">Öffentlich</option>
            <option value="private">Privat</option>
          </select>
        </div>

        <div class="field">
          <label for="yt-metadata-cooldown">Update-Cooldown (Sekunden)</label>
          <input
            id="yt-metadata-cooldown"
            :value="metadataCooldownSeconds"
            type="number"
            min="30"
            max="3600"
            :disabled="automationSaving || automation.mode === 'off'"
            @input="emit('update:metadataCooldownSeconds', Number(($event.target as HTMLInputElement).value))"
            @change="emit('saveAutomation', { metadata_update_cooldown_seconds: metadataCooldownSeconds })"
          />
          <p class="field-hint">
            Mindestabstand zwischen automatischen Titel-Updates (spart API-Credits).
          </p>
        </div>

        <div class="field">
          <label for="yt-credit-limit">Auto-Update Credit-Limit / Tag</label>
          <input
            id="yt-credit-limit"
            :value="metadataDailyCreditLimit"
            type="number"
            min="0"
            max="10000"
            step="50"
            :disabled="automationSaving || automation.mode === 'off'"
            @input="emit('update:metadataDailyCreditLimit', Number(($event.target as HTMLInputElement).value))"
            @change="emit('saveAutomation', { metadata_daily_credit_limit: metadataDailyCreditLimit })"
          />
          <p class="field-hint">
            Begrenzt Hintergrund-Updates (z. B. 2000 von 10000 Tages-Credits, 0 = unbegrenzt).
            <template v-if="automation.quota">
              <br />
              Heute geschätzt:
              <strong>{{ automation.quota.auto_update_used_today }}</strong>
              / {{ automation.quota.auto_update_daily_limit || '∞' }} Auto-Credits
              (Gesamt: {{ automation.quota.used_today }} / {{ automation.quota.daily_quota_limit }}).
            </template>
          </p>
        </div>
      </div>

      <p class="field-hint">
        „Nur RELAY“ lässt Studio- und Quick-Live-Broadcasts unberührt. Bei Offline-Abbruch wartet RELAY die konfigurierte Pause (<code>pause.max_minutes</code>) ab, bevor der Broadcast beendet wird.
      </p>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Titel &amp; Beschreibung (Baukasten)</h2>
          <p class="card-sub">
            Modulare Bausteine für automatisch erstellte YouTube-Lives (inkl. Live-Vorschau).
          </p>
        </div>
      </div>
      <BroadcastTemplateBuilder
        :model-value="broadcastTemplate"
        :streamers="streamers"
        :saving="templateSaving"
        @update:model-value="emit('update:broadcastTemplate', $event)"
        @save="emit('saveBroadcastTemplate')"
      />
    </section>
  </div>
</template>
