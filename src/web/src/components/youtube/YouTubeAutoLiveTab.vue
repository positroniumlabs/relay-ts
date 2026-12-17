<script setup lang="ts">
import type {
  AssistFallbackMode,
  AutoStartTimeWindow,
  BroadcastTemplateSettings,
  OnlineSettings,
  Playlist,
  PreferredAutoMode,
  StatusPayload,
  Streamer,
  YouTubeAutomationRuntimeState,
  YouTubeAutoStartMode,
  YouTubeAutoStopMode,
  YouTubeStatus,
} from '@/src/api/types';
import AutoLiveControl from '@/src/components/AutoLiveControl.vue';
import BroadcastTemplateBuilder from '@/src/components/BroadcastTemplateBuilder.vue';
import ToggleField from '@/src/components/ToggleField.vue';

export interface YouTubeAutomationPatch {
  mode?: 'off' | 'relay_only' | 'all';
  auto_start?: boolean | YouTubeAutoStartMode;
  auto_stop?: boolean | YouTubeAutoStopMode;
  auto_start_mode?: YouTubeAutoStartMode;
  auto_stop_mode?: YouTubeAutoStopMode;
  auto_start_window_minutes?: number;
  auto_start_delay_seconds?: number;
  auto_stop_delay_seconds?: number;
  auto_stop_idle_minutes?: number;
  auto_transition_retries?: number;
  auto_transition_backoff_seconds?: number;
  auto_start_time_window?: AutoStartTimeWindow;
  auto_stop_on_window_end?: boolean;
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

const props = defineProps<{
  connected: boolean;
  automation: YouTubeStatus['automation'];
  automationState: YouTubeAutomationRuntimeState | null;
  statusAutoLive?: StatusPayload['autolive'] | null;
  assistTransitioning: boolean;
  onlineSettings: OnlineSettings | null;
  preferredAutoMode: PreferredAutoMode;
  assistFallbackMode: AssistFallbackMode;
  assistFallbackOfflineMinutes: number;
  idleAllowWhileScreen: boolean;
  autoLiveDisconnectGraceSeconds: number;
  offlineFallbackTarget: string;
  preemptHigherPriority: boolean;
  preferredSaving: boolean;
  automationSaving: boolean;
  templateSaving: boolean;
  broadcastTemplate: BroadcastTemplateSettings;
  streamers: Streamer[];
  playlists: Playlist[];
  metadataCooldownSeconds: number;
  metadataDailyCreditLimit: number;
  autoStartWindowMinutes: number;
  autoStartDelaySeconds: number;
  autoStopDelaySeconds: number;
  autoStopIdleMinutes: number;
  autoTransitionRetries: number;
  autoTransitionBackoffSeconds: number;
  autoStartTimeWindow: AutoStartTimeWindow;
}>();

const emit = defineEmits<{
  (e: 'update:preferredAutoMode', value: PreferredAutoMode): void;
  (e: 'update:assistFallbackMode', value: AssistFallbackMode): void;
  (e: 'update:assistFallbackOfflineMinutes', value: number): void;
  (e: 'update:idleAllowWhileScreen', value: boolean): void;
  (e: 'update:autoLiveDisconnectGraceSeconds', value: number): void;
  (e: 'update:offlineFallbackTarget', value: string): void;
  (e: 'update:broadcastTemplate', value: BroadcastTemplateSettings): void;
  (e: 'update:metadataCooldownSeconds', value: number): void;
  (e: 'update:metadataDailyCreditLimit', value: number): void;
  (e: 'update:autoStartWindowMinutes', value: number): void;
  (e: 'update:autoStartDelaySeconds', value: number): void;
  (e: 'update:autoStopDelaySeconds', value: number): void;
  (e: 'update:autoStopIdleMinutes', value: number): void;
  (e: 'update:autoTransitionRetries', value: number): void;
  (e: 'update:autoTransitionBackoffSeconds', value: number): void;
  (e: 'update:autoStartTimeWindow', value: AutoStartTimeWindow): void;
  (
    e: 'savePreferredAutoMode',
    mode: PreferredAutoMode,
    preempt?: boolean,
    fallbackMode?: AssistFallbackMode,
    fallbackMinutes?: number,
    idleAllowScreen?: boolean,
    fallbackTarget?: string,
    disconnectGraceSeconds?: number,
  ): void;
  (e: 'saveAutomation', patch: YouTubeAutomationPatch): void;
  (e: 'saveBroadcastTemplate'): void;
  (e: 'goLiveHint', broadcastId: string): void;
  (e: 'refreshState'): void;
  (e: 'recheckAutoLive'): void;
  (e: 'clearCooldown', streamerId?: string): void;
  (e: 'syncMetadataNow', uploadThumbnail: boolean): void;
  (e: 'openConnection'): void;
}>();

const WEEKDAYS = [
  { day: 1, label: 'Mo' },
  { day: 2, label: 'Di' },
  { day: 3, label: 'Mi' },
  { day: 4, label: 'Do' },
  { day: 5, label: 'Fr' },
  { day: 6, label: 'Sa' },
  { day: 0, label: 'So' },
] as const;

function toggleWindowDay(day: number): void {
  const current = props.autoStartTimeWindow.days;
  const exists = current.includes(day);
  if (exists && current.length <= 1) return;
  const nextDays = exists ? current.filter((d) => d !== day) : [...current, day];
  const nextWindow: AutoStartTimeWindow = { ...props.autoStartTimeWindow, days: nextDays };
  emit('update:autoStartTimeWindow', nextWindow);
  emit('saveAutomation', { auto_start_time_window: nextWindow });
}

function updateTimeWindowField<K extends keyof AutoStartTimeWindow>(
  key: K,
  value: AutoStartTimeWindow[K],
  save = true,
): void {
  const nextWindow: AutoStartTimeWindow = { ...props.autoStartTimeWindow, [key]: value };
  emit('update:autoStartTimeWindow', nextWindow);
  if (save) {
    emit('saveAutomation', { auto_start_time_window: nextWindow });
  }
}

function formatEventTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function historyTone(status: 'ok' | 'pending' | 'warning' | 'error'): string {
  switch (status) {
    case 'ok':
      return 'tone-success';
    case 'pending':
      return 'tone-info';
    case 'warning':
      return 'tone-warning';
    case 'error':
      return 'tone-danger';
  }
}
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
                : preferredAutoMode === 'assist'
                  ? 'tone-info'
                  : preferredAutoMode !== 'off' && automation.auto_create_broadcast
                    ? 'tone-info'
                    : 'tone-success'
            "
          >
            {{
              automation.mode === 'off'
                ? 'Aus'
                : preferredAutoMode === 'assist'
                  ? 'Assist-Modus'
                  : preferredAutoMode === 'idle_only' && automation.auto_create_broadcast
                    ? 'Auto-Live (Idle)'
                    : preferredAutoMode === 'takeover' && automation.auto_create_broadcast
                      ? 'Auto-Live (Takeover)'
                      : automation.mode === 'all'
                        ? 'Alle'
                        : 'Nur RELAY'
            }}
          </span>
        </div>
      </div>

      <div v-if="automationState?.assist_hint" class="alert alert-warning assist-hint-banner">
        <div class="assist-hint-text">
          <strong>Assist-Hinweis:</strong> {{ automationState.assist_hint.message }}
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="assistTransitioning"
          @click="emit('goLiveHint', automationState.assist_hint.broadcast_id)"
        >
          {{ assistTransitioning ? 'Schalte live…' : 'Jetzt live gehen' }}
        </button>
      </div>

      <div class="settings-grid">
        <div class="field">
          <label for="yt-preferred-mode">Bevorzugte Streamer &amp; AutoLive-Modus</label>
          <select
            id="yt-preferred-mode"
            :value="preferredAutoMode"
            :disabled="preferredSaving || !onlineSettings"
            @change="
              const mode = ($event.target as HTMLSelectElement).value as PreferredAutoMode;
              emit('update:preferredAutoMode', mode);
              emit('savePreferredAutoMode', mode);
            "
          >
            <option value="off">Aus – nur manuell starten</option>
            <option value="idle_only">AutoLive (Idle-Only) – nur bei Leerlauf starten</option>
            <option value="takeover">AutoLive (Takeover) – laufenden Stream übernehmen</option>
            <option value="assist">Assist – begleiten bei Eigen-Stream (kein Auto-Start/Stop)</option>
          </select>
          <p class="field-hint">
            <template v-if="preferredAutoMode === 'assist'">
              <strong>Assist:</strong> Hält Titel, Beschreibung &amp; Thumbnail aktuell und warnt bei
              „testing“-Broadcasts, startet/stoppt aber nichts automatisch.
            </template>
            <template v-else>
              „Idle-Only“ überwacht bevorzugte Streamer und startet sie nur bei reinem Idle.
            </template>
          </p>
        </div>

        <template v-if="preferredAutoMode === 'assist'">
          <div class="field">
            <label for="yt-assist-fallback">Assist-Fallback (wenn Streamer offline)</label>
            <select
              id="yt-assist-fallback"
              :value="assistFallbackMode"
              :disabled="preferredSaving || !onlineSettings"
              @change="
                const fb = ($event.target as HTMLSelectElement).value as AssistFallbackMode;
                emit('update:assistFallbackMode', fb);
                emit('savePreferredAutoMode', preferredAutoMode, undefined, fb);
              "
            >
              <option value="off">Kein Fallback (rein Assist)</option>
              <option value="idle_only">Fallback auf AutoLive (Idle-Only)</option>
              <option value="takeover">Fallback auf AutoLive (Takeover)</option>
            </select>
            <p class="field-hint">
              Greift, wenn der primäre bevorzugte Streamer offline ist (z. B. Ersatz-Streamer übernehmen).
            </p>
          </div>

          <div class="field">
            <label for="yt-assist-fallback-mins">Fallback nach Offline-Zeit (Minuten)</label>
            <input
              id="yt-assist-fallback-mins"
              :value="assistFallbackOfflineMinutes"
              type="number"
              min="0"
              max="1440"
              :disabled="preferredSaving || !onlineSettings || assistFallbackMode === 'off'"
              @input="emit('update:assistFallbackOfflineMinutes', Number(($event.target as HTMLInputElement).value))"
              @change="
                emit(
                  'savePreferredAutoMode',
                  preferredAutoMode,
                  undefined,
                  assistFallbackMode,
                  assistFallbackOfflineMinutes,
                )
              "
            />
            <p class="field-hint">
              Wartezeit in Minuten offline, bevor der AutoLive-Fallback übernimmt (0 = sofort).
            </p>
          </div>
        </template>

        <ToggleField
          v-if="preferredAutoMode === 'idle_only'"
          :model-value="idleAllowWhileScreen"
          label="Im IDLE-Modus auch über Pausenscreen übernehmen"
          description="Erlaubt automatisches Übernehmen bevorzugter Streamer, wenn gerade ein manueller Pause-/Startbildschirm läuft (ohne aktive Quelle)."
          :disabled="preferredSaving || !onlineSettings"
          @update:model-value="
            emit('update:idleAllowWhileScreen', $event);
            emit('savePreferredAutoMode', preferredAutoMode, undefined, undefined, undefined, $event);
          "
        />

        <div v-if="preferredAutoMode !== 'off'" class="field">
          <label for="yt-offline-fallback-target">Offline-Fallback-Ziel (Lückenfüller)</label>
          <select
            id="yt-offline-fallback-target"
            :value="offlineFallbackTarget"
            :disabled="preferredSaving || !onlineSettings"
            @change="
              const next = ($event.target as HTMLSelectElement).value;
              emit('update:offlineFallbackTarget', next);
              emit('savePreferredAutoMode', preferredAutoMode, undefined, undefined, undefined, undefined, next);
            "
          >
            <option value="">Kein Lückenfüller (Idle bleiben)</option>
            <option value="queue">Regie-Queue starten</option>
            <option
              v-for="pl in playlists"
              :key="pl.id"
              :value="`playlist:${pl.id}`"
            >
              Playlist: {{ pl.name }}
            </option>
          </select>
          <p class="field-hint">
            Startet im Takeover-/Fallback-Betrieb automatisch, wenn alle bevorzugten Streamer offline sind.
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
          description="Legt beim Streamstart einen Broadcast an, falls noch keiner existiert (im Assist-Modus inaktiv)."
          :disabled="automationSaving || automation.mode === 'off'"
          @update:model-value="emit('saveAutomation', { auto_create_broadcast: $event })"
        />

        <div class="field">
          <label for="yt-auto-start-mode">Automatisch live schalten</label>
          <select
            id="yt-auto-start-mode"
            :value="automation.auto_start_mode"
            :disabled="automationSaving || automation.mode === 'off'"
            @change="
              emit('saveAutomation', {
                auto_start_mode: ($event.target as HTMLSelectElement).value as YouTubeAutoStartMode,
              })
            "
          >
            <option value="always">Immer beim Sink-Start</option>
            <option value="window_only">Nur im konfigurierten Zeitfenster</option>
            <option value="off">Aus – nur manuell live schalten</option>
          </select>
          <p class="field-hint">
            Steuert die automatische Transition auf „live“ (im Assist-Modus pausiert).
          </p>
        </div>

        <div class="field">
          <label for="yt-auto-stop-mode">Automatisch beenden</label>
          <select
            id="yt-auto-stop-mode"
            :value="automation.auto_stop_mode"
            :disabled="automationSaving || automation.mode === 'off'"
            @change="
              emit('saveAutomation', {
                auto_stop_mode: ($event.target as HTMLSelectElement).value as YouTubeAutoStopMode,
              })
            "
          >
            <option value="always">Bei Stopp / Pause-Ende (mit Cooldown)</option>
            <option value="idle_only">Erst nach längerem Leerlauf (Idle-Minuten)</option>
            <option value="off">Aus – nur manuell beenden</option>
          </select>
          <p class="field-hint">
            Schützt laufende Broadcasts bei kurzen Unterbrechungen vor vorzeitigem „complete“.
          </p>
        </div>

        <ToggleField
          :model-value="preemptHigherPriority"
          label="Höhere Priorität übernimmt"
          description="Laufenden Auto-Live wechseln, wenn ein bevorzugter Streamer mit kleinerer Prio-Zahl online geht."
          :disabled="preferredSaving || !onlineSettings || preferredAutoMode === 'off' || preferredAutoMode === 'assist'"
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

      <div
        v-if="automation.auto_start_mode === 'window_only' || autoStartTimeWindow.enabled"
        class="window-subcard"
      >
        <div class="window-subhead">
          <strong>Zeitfenster-Regel (Auto-Start)</strong>
          <span
            class="badge badge-xs"
            :class="automationState?.within_start_window === false ? 'tone-warning' : 'tone-success'"
          >
            {{ automationState?.within_start_window === false ? 'Außerhalb' : 'Aktiv' }}
          </span>
        </div>
        <div class="weekday-row" role="group" aria-label="Wochentage für Auto-Start">
          <button
            v-for="item in WEEKDAYS"
            :key="item.day"
            type="button"
            class="day-chip"
            :class="{ 'is-active': autoStartTimeWindow.days.includes(item.day) }"
            :disabled="automationSaving || automation.mode === 'off'"
            @click="toggleWindowDay(item.day)"
          >
            {{ item.label }}
          </button>
        </div>
        <div class="settings-grid">
          <div class="field">
            <label for="yt-window-start">Startzeit (HH:MM)</label>
            <input
              id="yt-window-start"
              :value="autoStartTimeWindow.start_time"
              type="time"
              :disabled="automationSaving || automation.mode === 'off'"
              @change="
                updateTimeWindowField('start_time', ($event.target as HTMLInputElement).value)
              "
            />
          </div>
          <div class="field">
            <label for="yt-window-end">Endzeit (HH:MM)</label>
            <input
              id="yt-window-end"
              :value="autoStartTimeWindow.end_time"
              type="time"
              :disabled="automationSaving || automation.mode === 'off'"
              @change="
                updateTimeWindowField('end_time', ($event.target as HTMLInputElement).value)
              "
            />
          </div>
          <div class="field">
            <label for="yt-window-tz">Zeitzone (IANA)</label>
            <input
              id="yt-window-tz"
              :value="autoStartTimeWindow.timezone"
              type="text"
              placeholder="Europe/Berlin"
              :disabled="automationSaving || automation.mode === 'off'"
              @change="
                updateTimeWindowField('timezone', ($event.target as HTMLInputElement).value.trim() || 'Europe/Berlin')
              "
            />
          </div>
        </div>
        <ToggleField
          :model-value="Boolean(automation.auto_stop_on_window_end)"
          label="Stream am Fenster-Ende automatisch stoppen"
          description="Beendet einen laufenden AutoLive-Stream und schließt den YouTube-Broadcast, sobald das eingestellte Zeitfenster schließt."
          :disabled="automationSaving || automation.mode === 'off'"
          @update:model-value="emit('saveAutomation', { auto_stop_on_window_end: $event })"
        />
      </div>

      <p class="field-hint">
        „Nur RELAY“ lässt Studio- und Quick-Live-Broadcasts unberührt. Bei Offline-Abbruch wartet RELAY die konfigurierte Pause (<code>pause.max_minutes</code>) ab, bevor der Broadcast beendet wird.
      </p>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">Start/Stop-Timing, Cooldowns &amp; Retries</h2>
          <p class="card-sub">
            Feinsteuerung gegen Flapping, vorzeitiges Beenden und kurzzeitige YouTube-API-Fehler.
          </p>
        </div>
      </div>

      <div class="settings-grid">
        <div class="field">
          <label for="yt-start-window-mins">Suchfenster geplanter Broadcasts (Minuten)</label>
          <input
            id="yt-start-window-mins"
            :value="autoStartWindowMinutes"
            type="number"
            min="1"
            max="1440"
            :disabled="automationSaving || automation.mode === 'off'"
            @input="emit('update:autoStartWindowMinutes', Number(($event.target as HTMLInputElement).value))"
            @change="emit('saveAutomation', { auto_start_window_minutes: autoStartWindowMinutes })"
          />
          <p class="field-hint">
            Maximaler Abstand zur geplanten Startzeit (± Minuten, Standard: 30).
          </p>
        </div>

        <div class="field">
          <label for="yt-start-delay-secs">Auto-Start-Verzögerung (Sekunden)</label>
          <input
            id="yt-start-delay-secs"
            :value="autoStartDelaySeconds"
            type="number"
            min="0"
            max="3600"
            :disabled="automationSaving || automation.mode === 'off'"
            @input="emit('update:autoStartDelaySeconds', Number(($event.target as HTMLInputElement).value))"
            @change="emit('saveAutomation', { auto_start_delay_seconds: autoStartDelaySeconds })"
          />
          <p class="field-hint">
            Wartezeit nach Online-Erkennung des bevorzugten Streamers (Schutz gegen Flapping, 0 = sofort).
          </p>
        </div>

        <div class="field">
          <label for="yt-autolive-disconnect-grace">Abbruch-Kulanz im AutoLive (Sekunden)</label>
          <input
            id="yt-autolive-disconnect-grace"
            :value="autoLiveDisconnectGraceSeconds"
            type="number"
            min="0"
            max="300"
            :disabled="preferredSaving || !onlineSettings"
            @input="emit('update:autoLiveDisconnectGraceSeconds', Number(($event.target as HTMLInputElement).value))"
            @change="
              emit(
                'savePreferredAutoMode',
                preferredAutoMode,
                undefined,
                undefined,
                undefined,
                undefined,
                undefined,
                autoLiveDisconnectGraceSeconds,
              )
            "
          />
          <p class="field-hint">
            Maximale Reconnect-Wartezeit bei Abbruch eines AutoLive-Streams (0 = sofort in Idle/nächster Streamer; bei eindeutigem Offline-Signal nach 1–2 Checks).
          </p>
        </div>

        <div class="field">
          <label for="yt-stop-delay-secs">Auto-Stop Cooldown (Sekunden)</label>
          <input
            id="yt-stop-delay-secs"
            :value="autoStopDelaySeconds"
            type="number"
            min="0"
            max="3600"
            :disabled="automationSaving || automation.mode === 'off'"
            @input="emit('update:autoStopDelaySeconds', Number(($event.target as HTMLInputElement).value))"
            @change="emit('saveAutomation', { auto_stop_delay_seconds: autoStopDelaySeconds })"
          />
          <p class="field-hint">
            Verzögerung vor „complete“ nach Stream-Ende (wird bei Neustart abgebrochen).
          </p>
        </div>

        <div class="field">
          <label for="yt-stop-idle-mins">Leerlauf-Wartezeit bis Auto-Stop (Minuten)</label>
          <input
            id="yt-stop-idle-mins"
            :value="autoStopIdleMinutes"
            type="number"
            min="0"
            max="1440"
            :disabled="automationSaving || automation.mode === 'off' || automation.auto_stop_mode !== 'idle_only'"
            @input="emit('update:autoStopIdleMinutes', Number(($event.target as HTMLInputElement).value))"
            @change="emit('saveAutomation', { auto_stop_idle_minutes: autoStopIdleMinutes })"
          />
          <p class="field-hint">
            Aktiv bei Modus „Erst nach längerem Leerlauf“.
          </p>
        </div>

        <div class="field">
          <label for="yt-transition-retries">API-Retry-Versuche (Transition)</label>
          <input
            id="yt-transition-retries"
            :value="autoTransitionRetries"
            type="number"
            min="0"
            max="10"
            :disabled="automationSaving || automation.mode === 'off'"
            @input="emit('update:autoTransitionRetries', Number(($event.target as HTMLInputElement).value))"
            @change="emit('saveAutomation', { auto_transition_retries: autoTransitionRetries })"
          />
          <p class="field-hint">
            Wiederholungen bei transienten YouTube-Transition-Fehlern (0 = kein Retry).
          </p>
        </div>

        <div class="field">
          <label for="yt-transition-backoff">Retry-Backoff Basis (Sekunden)</label>
          <input
            id="yt-transition-backoff"
            :value="autoTransitionBackoffSeconds"
            type="number"
            min="1"
            max="60"
            :disabled="automationSaving || automation.mode === 'off' || autoTransitionRetries === 0"
            @input="emit('update:autoTransitionBackoffSeconds', Number(($event.target as HTMLInputElement).value))"
            @change="emit('saveAutomation', { auto_transition_backoff_seconds: autoTransitionBackoffSeconds })"
          />
          <p class="field-hint">
            Wartezeit vor erneutem Versuch (steigt pro Versuch linear an).
          </p>
        </div>
      </div>
    </section>

    <section class="card">
      <div class="card-head">
        <div>
          <h2 class="card-title">AutoLive-Status &amp; Übergangs-Historie</h2>
          <p class="card-sub">
            Aktive Verzögerungen, Cooldown-Timer, Assist-Status und letzte automatische Übergänge.
          </p>
        </div>
        <div class="row-actions">
          <button type="button" class="btn btn-ghost btn-sm" @click="emit('refreshState')">
            Aktualisieren
          </button>
        </div>
      </div>

      <div v-if="statusAutoLive?.active && !statusAutoLive.monitor_usable" class="alert alert-warning assist-hint-banner">
        <div class="assist-hint-text">
          <strong>Online-Monitor inaktiv:</strong> Quelle steht auf „{{ statusAutoLive.monitor_provider }}“, ist aber nicht nutzbar (z. B. fehlende Quell-URL).
        </div>
      </div>

      <div v-if="automationState" class="state-summary">
        <span class="badge tone-neutral">
          Modus: {{ automationState.effective_mode.toUpperCase() }}
        </span>
        <span
          v-if="statusAutoLive?.session_origin && statusAutoLive.session_origin !== 'manual'"
          class="badge tone-success"
        >
          Aktive AutoLive-Session
        </span>
        <span
          v-if="statusAutoLive?.disconnect_grace_remaining_seconds !== null && statusAutoLive?.disconnect_grace_remaining_seconds !== undefined"
          class="badge tone-warning"
        >
          Abbruch-Kulanz: {{ statusAutoLive.disconnect_grace_remaining_seconds }} s
        </span>
        <span
          v-if="automationState.assist_active"
          class="badge tone-info"
        >
          Assist aktiv{{ automationState.assist_streamer_id ? ` (${automationState.assist_streamer_id})` : '' }}
        </span>
        <span
          v-if="automationState.assist_fallback_active"
          class="badge tone-warning"
        >
          Assist-Fallback aktiv
        </span>
        <span
          v-for="delay in automationState.pending_start_delays"
          :key="`start-${delay.streamer_id}`"
          class="badge tone-info"
        >
          Start-Delay: {{ delay.streamer_name }} ({{ delay.remaining_seconds }} s)
        </span>
        <span
          v-for="(stop, idx) in automationState.pending_stop_timers"
          :key="`stop-${idx}`"
          class="badge tone-warning"
        >
          Auto-Stop ({{ stop.mode === 'idle_only' ? 'Idle' : 'Cooldown' }}): {{ stop.remaining_seconds }} s
        </span>
        <span
          v-for="sup in automationState.suppressed_streamers ?? []"
          :key="`sup-${sup.streamer_id}`"
          class="badge tone-neutral"
        >
          Sperre: {{ sup.streamer_name }} ({{ sup.remaining_seconds }} s)
        </span>
      </div>

      <div class="autolive-quick-actions">
        <button type="button" class="btn btn-ghost btn-sm" @click="emit('recheckAutoLive')">
          Jetzt prüfen &amp; übernehmen
        </button>
        <button
          v-if="(automationState?.suppressed_streamers?.length ?? 0) > 0"
          type="button"
          class="btn btn-ghost btn-sm"
          @click="emit('clearCooldown')"
        >
          Cooldown-Sperren aufheben
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="emit('syncMetadataNow', false)">
          YT-Metadaten jetzt pushen
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="emit('syncMetadataNow', true)">
          YT-Meta + Slate jetzt pushen
        </button>
      </div>

      <div v-if="!automationState || automationState.history.length === 0" class="empty-history">
        Noch keine automatischen Übergänge in dieser Sitzung protokolliert.
      </div>
      <div v-else class="history-list">
        <div
          v-for="entry in automationState.history.slice(0, 15)"
          :key="entry.id"
          class="history-row"
        >
          <span class="history-time mono">{{ formatEventTime(entry.timestamp) }}</span>
          <span class="badge badge-xs" :class="historyTone(entry.status)">{{ entry.kind }}</span>
          <span class="history-msg">{{ entry.message }}</span>
          <span class="history-meta mono">
            <template v-if="entry.broadcast_id">{{ entry.broadcast_id }} · </template>
            <template v-if="entry.delay_seconds > 0">Delay {{ entry.delay_seconds }}s · </template>
            <template v-if="entry.attempts > 1">{{ entry.attempts }} Versuche · </template>
            {{ entry.reason }}
          </span>
        </div>
      </div>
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

<style scoped>
.assist-hint-banner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.window-subcard {
  margin-top: 14px;
  padding: 12px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.22));
  border-radius: var(--radius-card, 3px);
  background: var(--surface-2, #111622);
}

.window-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.weekday-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.day-chip {
  padding: 4px 10px;
  font-size: 12px;
  font-weight: 600;
  border-radius: var(--radius-control, 3px);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.25));
  background: var(--surface-1, #0b0e14);
  color: var(--text-muted, #94a3b8);
  cursor: pointer;
}

.day-chip.is-active {
  background: var(--accent, #3b82f6);
  border-color: var(--accent, #3b82f6);
  color: #ffffff;
}

.state-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.empty-history {
  color: var(--text-muted, #94a3b8);
  font-size: 13px;
  padding: 8px 0;
}

.history-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.history-row {
  display: grid;
  grid-template-columns: auto auto 1fr auto;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: var(--surface-2, #111622);
  border: 1px solid var(--border-subtle, rgba(148, 163, 184, 0.14));
  border-radius: var(--radius-control, 3px);
  font-size: 12.5px;
}

.history-time {
  color: var(--text-muted, #94a3b8);
  font-size: 11.5px;
}

.history-msg {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.history-meta {
  color: var(--text-muted, #94a3b8);
  font-size: 11px;
}

@media (max-width: 720px) {
  .history-row {
    grid-template-columns: auto 1fr;
  }
  .history-msg,
  .history-meta {
    grid-column: 1 / -1;
  }
}

.autolive-quick-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
</style>
