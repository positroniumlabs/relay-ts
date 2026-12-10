<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type {
  AiAgentSettings,
  AiConnectionTestResult,
  AutopilotDryRunResult,
  AutopilotMode,
  AutopilotStatus,
  Playlist,
  YouTubeAutopilotSettings,
} from '@/src/api/types';
import { useToast } from '@/src/composables/useToast';
import { useStore } from '@/src/composables/useStore';
import { formatDateTime } from '@/src/utils/format';
import ToggleField from '@/src/components/ToggleField.vue';

const props = defineProps<{
  connected: boolean;
  playlists: Playlist[];
}>();

const emit = defineEmits<{
  (e: 'broadcast-changed'): void;
}>();

const { pushToast } = useToast();
const { store } = useStore();

const loading = ref(false);
const saving = ref(false);
const evaluating = ref(false);
const actingProposalId = ref<string | null>(null);
const autopilot = ref<AutopilotStatus | null>(null);
const dryRunResult = ref<AutopilotDryRunResult | null>(null);

const aiSaving = ref(false);
const aiTesting = ref(false);
const aiTestResult = ref<AiConnectionTestResult | null>(null);
const aiKeyInput = ref('');
const aiKeySet = ref(false);
const blockedWordsInput = ref('');

const showConfig = ref(false);
const showDecisions = ref(false);

const form = reactive<YouTubeAutopilotSettings>({
  mode: 'off',
  lead_minutes: 15,
  title_template: '{streamer} – TikTok Live ({date})',
  description_template: 'Live-Restream von {streamer} (@{handle}) über RELAY.\nGestartet am {date} um {time}.',
  privacy: 'unlisted',
  enable_dvr: true,
  strategy: 'continuous_show',
  update_metadata_on_switch: true,
  auto_thumbnail: 'off',
  rotation_hours: 11.5,
  auto_complete_on_stop: true,
  offline_grace_minutes: 10,
  fallback_action: 'none',
  fallback_playlist_id: '',
  poll_interval_seconds: 60,
  ai_enabled: false,
});

const aiForm = reactive<Omit<AiAgentSettings, 'api_key' | 'api_key_set'>>({
  enabled: false,
  provider: 'openai',
  base_url: '',
  model: 'gpt-4o-mini',
  system_prompt:
    'Du bist ein professioneller Broadcast-Regisseur für einen TikTok-zu-YouTube-Restream. Antworte präzise auf Deutsch.',
  temperature: 0.4,
  timeout_ms: 12000,
  blocked_words: [],
  allow_auto_execute: false,
});

const PHASE_META: Record<string, { label: string; tone: string }> = {
  idle: { label: 'Bereit', tone: 'tone-neutral' },
  planning: { label: 'Plant Broadcast', tone: 'tone-info' },
  ready: { label: 'Broadcast bereit', tone: 'tone-success' },
  preflight: { label: 'Pre-Flight', tone: 'tone-warning' },
  live: { label: 'Live überwacht', tone: 'tone-success' },
  rotating: { label: 'Rotation', tone: 'tone-warning' },
  error: { label: 'Fehler', tone: 'tone-danger' },
};

const phaseBadge = computed(() => {
  const phase = autopilot.value?.phase ?? 'idle';
  return PHASE_META[phase] ?? { label: phase, tone: 'tone-neutral' };
});

const pendingProposals = computed(() => autopilot.value?.pending_proposals ?? []);

function syncFormFromStatus(data: AutopilotStatus): void {
  autopilot.value = data;
  Object.assign(form, data.settings);
  store.autopilot = {
    mode: data.mode,
    phase: data.phase,
    active_broadcast_id: data.active_broadcast?.id ?? null,
    pending_proposals: data.pending_proposals.length,
  };
}

async function loadAll(): Promise<void> {
  loading.value = true;
  try {
    const [ap, settings] = await Promise.all([
      api.youtube.autopilotStatus(),
      api.settings.get().catch(() => null),
    ]);
    syncFormFromStatus(ap);
    if (settings?.ai_agent) {
      aiForm.enabled = settings.ai_agent.enabled;
      aiForm.provider = settings.ai_agent.provider;
      aiForm.base_url = settings.ai_agent.base_url;
      aiForm.model = settings.ai_agent.model;
      aiForm.system_prompt = settings.ai_agent.system_prompt;
      aiForm.temperature = settings.ai_agent.temperature;
      aiForm.timeout_ms = settings.ai_agent.timeout_ms;
      aiForm.blocked_words = settings.ai_agent.blocked_words ?? [];
      aiForm.allow_auto_execute = settings.ai_agent.allow_auto_execute;
      aiKeySet.value = Boolean(settings.ai_agent.api_key_set);
      blockedWordsInput.value = aiForm.blocked_words.join(', ');
    }
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    loading.value = false;
  }
}

async function setMode(mode: AutopilotMode): Promise<void> {
  saving.value = true;
  try {
    const updated = await api.youtube.updateAutopilot({ mode });
    syncFormFromStatus(updated);
    pushToast(
      mode === 'autopilot'
        ? 'AUTOPILOT-Modus aktiviert.'
        : mode === 'assist'
          ? 'ASSIST-Modus (1-Klick-Freigabe) aktiviert.'
          : 'YouTube-Autopilot deaktiviert.',
      'success',
    );
    emit('broadcast-changed');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    saving.value = false;
  }
}

async function saveAutopilotConfig(): Promise<void> {
  saving.value = true;
  try {
    const updated = await api.youtube.updateAutopilot({ ...form });
    syncFormFromStatus(updated);
    pushToast('Autopilot-Regeln gespeichert.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    saving.value = false;
  }
}

async function evaluateNow(dryRun = false): Promise<void> {
  evaluating.value = true;
  try {
    if (dryRun) {
      dryRunResult.value = await api.youtube.evaluateAutopilot(true);
    } else {
      dryRunResult.value = null;
      const updated = await api.youtube.evaluateAutopilot(false);
      syncFormFromStatus(updated);
      emit('broadcast-changed');
      pushToast('Autopilot-Auswertung abgeschlossen.', 'success');
    }
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    evaluating.value = false;
  }
}

async function approveProposal(id: string): Promise<void> {
  actingProposalId.value = id;
  try {
    const updated = await api.youtube.approveProposal(id);
    syncFormFromStatus(updated);
    emit('broadcast-changed');
    pushToast('Vorschlag freigegeben und ausgeführt.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    actingProposalId.value = null;
  }
}

async function rejectProposal(id: string): Promise<void> {
  actingProposalId.value = id;
  try {
    const updated = await api.youtube.rejectProposal(id);
    syncFormFromStatus(updated);
    pushToast('Vorschlag verworfen.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    actingProposalId.value = null;
  }
}

async function saveAiConfig(options?: { clearKey?: boolean }): Promise<void> {
  aiSaving.value = true;
  try {
    const words = blockedWordsInput.value
      .split(',')
      .map((w) => w.trim())
      .filter(Boolean);
    const trimmedKey = aiKeyInput.value.trim();
    const saved = await api.settings.update({
      ai_agent: {
        ...aiForm,
        blocked_words: words,
        ...(options?.clearKey
          ? { api_key: null }
          : trimmedKey
            ? { api_key: trimmedKey }
            : {}),
      },
    });
    if (saved.ai_agent) {
      aiKeySet.value = Boolean(saved.ai_agent.api_key_set);
      aiForm.blocked_words = saved.ai_agent.blocked_words ?? [];
      blockedWordsInput.value = aiForm.blocked_words.join(', ');
    }
    aiKeyInput.value = '';
    // Keep autopilot.ai_enabled aligned when toggling AI agent
    if (form.ai_enabled !== aiForm.enabled) {
      form.ai_enabled = aiForm.enabled;
      const updated = await api.youtube.updateAutopilot({ ai_enabled: aiForm.enabled });
      syncFormFromStatus(updated);
    } else {
      await loadAll();
    }
    pushToast('KI-Agent-Einstellungen gespeichert.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    aiSaving.value = false;
  }
}

async function testAiConnection(): Promise<void> {
  aiTesting.value = true;
  aiTestResult.value = null;
  try {
    aiTestResult.value = await api.youtube.testAi();
    if (aiTestResult.value.ok) {
      pushToast(`KI-Verbindung OK (${aiTestResult.value.latency_ms ?? 0} ms).`, 'success');
    } else {
      pushToast(aiTestResult.value.error ?? 'KI-Test fehlgeschlagen.', 'error');
    }
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    aiTesting.value = false;
  }
}

watch(
  () => store.autopilot,
  (summary) => {
    if (!summary || !autopilot.value) return;
    if (
      summary.mode !== autopilot.value.mode ||
      summary.phase !== autopilot.value.phase ||
      summary.pending_proposals !== autopilot.value.pending_proposals.length
    ) {
      void api.youtube.autopilotStatus().then(syncFormFromStatus).catch(() => undefined);
    }
  },
);

onMounted(() => {
  void loadAll();
});
</script>

<template>
  <section class="card autopilot-card">
    <div class="card-head">
      <div>
        <div class="autopilot-title-row">
          <h2 class="card-title">AUTOPILOT</h2>
          <span class="badge" :class="phaseBadge.tone">{{ phaseBadge.label }}</span>
          <span
            v-if="autopilot?.ai.enabled"
            class="badge"
            :class="autopilot.ai.configured ? 'tone-info' : 'tone-warning'"
          >
            KI · {{ autopilot.ai.provider }}
          </span>
        </div>
        <p class="card-sub">
          Automatische YouTube-Broadcast-Planung, Start, Laufzeit-Rotation &amp; optionaler KI-Regie-Agent.
        </p>
      </div>

      <div class="mode-switch" role="group" aria-label="Autopilot-Modus">
        <button
          type="button"
          class="mode-btn"
          :class="{ active: form.mode === 'off' }"
          :disabled="saving"
          @click="setMode('off')"
        >
          Aus
        </button>
        <button
          type="button"
          class="mode-btn"
          :class="{ active: form.mode === 'assist' }"
          :disabled="saving"
          @click="setMode('assist')"
        >
          Assist
          <span v-if="pendingProposals.length > 0" class="proposal-count mono">
            {{ pendingProposals.length }}
          </span>
        </button>
        <button
          type="button"
          class="mode-btn is-auto"
          :class="{ active: form.mode === 'autopilot' }"
          :disabled="saving"
          @click="setMode('autopilot')"
        >
          Autopilot
        </button>
      </div>
    </div>

    <div v-if="!props.connected" class="alert alert-warning">
      Bitte zuerst oben das YouTube-Konto verbinden, damit der Autopilot Broadcasts planen und steuern kann.
    </div>

    <div v-if="autopilot?.last_error" class="alert alert-error" role="alert">
      {{ autopilot.last_error }}
    </div>

    <!-- Live Status & Next Action -->
    <div class="autopilot-status-bar">
      <div class="ap-stat">
        <span class="ap-stat-label">Nächster Schritt</span>
        <span class="ap-stat-val">
          {{ autopilot?.next_action ?? (form.mode === 'off' ? 'Autopilot ist ausgeschaltet.' : 'Warte auf Status…') }}
        </span>
      </div>
      <div v-if="autopilot?.active_broadcast" class="ap-stat">
        <span class="ap-stat-label">Aktiver Broadcast</span>
        <a
          :href="autopilot.active_broadcast.watch_url"
          target="_blank"
          rel="noopener noreferrer"
          class="ap-stat-val"
        >
          {{ autopilot.active_broadcast.title }}
        </a>
      </div>
      <div v-if="autopilot?.rotation_due_at" class="ap-stat">
        <span class="ap-stat-label">Geplante Rotation</span>
        <span class="ap-stat-val mono">{{ formatDateTime(autopilot.rotation_due_at) }}</span>
      </div>
      <div class="ap-stat-actions">
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          :disabled="evaluating || !props.connected"
          @click="evaluateNow(true)"
        >
          Vorschau (Dry-Run)
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="evaluating || form.mode === 'off' || !props.connected"
          @click="evaluateNow(false)"
        >
          <span v-if="evaluating" class="spinner" aria-hidden="true"></span>
          Jetzt prüfen
        </button>
      </div>
    </div>

    <!-- Dry-Run Result -->
    <div v-if="dryRunResult" class="dry-run-box">
      <div class="dry-run-head">
        <strong>Dry-Run Vorschau · {{ dryRunResult.planned_action }}</strong>
        <button type="button" class="btn btn-ghost btn-xs" @click="dryRunResult = null">Schließen</button>
      </div>
      <p class="small">{{ dryRunResult.detail }}</p>
      <div v-if="dryRunResult.metadata_preview" class="dry-run-meta">
        <span class="badge" :class="dryRunResult.metadata_preview.source === 'ai' ? 'tone-info' : 'tone-neutral'">
          {{ dryRunResult.metadata_preview.source === 'ai' ? 'KI-Titel' : 'Vorlage' }}
        </span>
        <span class="mono small">{{ dryRunResult.metadata_preview.title }}</span>
      </div>
    </div>

    <!-- Pending Assist Proposals -->
    <div v-if="pendingProposals.length > 0" class="proposals-block">
      <h3 class="ap-subhead">Offene Freigaben (Assist-Modus)</h3>
      <div v-for="prop in pendingProposals" :key="prop.id" class="proposal-row">
        <div class="proposal-info">
          <div class="proposal-top">
            <span class="badge" :class="prop.source === 'ai' ? 'tone-info' : 'tone-neutral'">
              {{ prop.source === 'ai' ? 'KI-Vorschlag' : 'Regel' }}
            </span>
            <span class="badge tone-warning">{{ prop.kind }}</span>
            <strong>{{ prop.title }}</strong>
          </div>
          <p class="small muted">{{ prop.reason }}</p>
        </div>
        <div class="proposal-actions">
          <button
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="actingProposalId !== null"
            @click="approveProposal(prop.id)"
          >
            Freigeben
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="actingProposalId !== null"
            @click="rejectProposal(prop.id)"
          >
            Verwerfen
          </button>
        </div>
      </div>
    </div>

    <!-- Configuration & AI Accordion -->
    <div class="ap-section-toggles">
      <button type="button" class="btn btn-ghost btn-sm" @click="showConfig = !showConfig">
        {{ showConfig ? '▾ Regeln & KI-Agent ausblenden' : '▸ Regeln, Templates & optionalen KI-Agent konfigurieren' }}
      </button>
      <button type="button" class="btn btn-ghost btn-sm" @click="showDecisions = !showDecisions">
        {{ showDecisions ? '▾ Entscheidungsprotokoll ausblenden' : `▸ Entscheidungsprotokoll (${autopilot?.decisions.length ?? 0})` }}
      </button>
    </div>

    <div v-if="showConfig" class="ap-config-panels">
      <div class="ap-panel">
        <h3 class="ap-subhead">Autopilot-Regeln</h3>
        <div class="settings-grid">
          <div class="field">
            <label for="ap-strategy">Broadcast-Strategie</label>
            <select id="ap-strategy" v-model="form.strategy">
              <option value="continuous_show">Durchgehende Show (Metadaten bei Wechsel patchen)</option>
              <option value="per_streamer">Neuer Broadcast je Streamer-Wechsel</option>
            </select>
          </div>
          <div class="field">
            <label for="ap-privacy">Standard-Sichtbarkeit</label>
            <select id="ap-privacy" v-model="form.privacy">
              <option value="public">Öffentlich</option>
              <option value="unlisted">Nicht gelistet</option>
              <option value="private">Privat</option>
            </select>
          </div>
          <div class="field">
            <label for="ap-lead">Vorlaufzeit (Minuten)</label>
            <input id="ap-lead" v-model.number="form.lead_minutes" type="number" min="1" max="240" />
          </div>
          <div class="field">
            <label for="ap-rot">Laufzeit-Rotation (Stunden, 0 = Aus)</label>
            <input id="ap-rot" v-model.number="form.rotation_hours" type="number" step="0.5" min="0" max="11.8" />
          </div>
          <div class="field">
            <label for="ap-thumb">Auto-Thumbnail</label>
            <select id="ap-thumb" v-model="form.auto_thumbnail">
              <option value="off">Aus</option>
              <option value="pause_slate">Titel-Slate generieren</option>
              <option value="overlay_preview">Overlay-Canvas Snapshot</option>
            </select>
          </div>
          <div class="field">
            <label for="ap-grace">Offline-Grace vor Stopp/Fallback (Min.)</label>
            <input id="ap-grace" v-model.number="form.offline_grace_minutes" type="number" min="0" max="120" />
          </div>
          <div class="field">
            <label for="ap-fallback">Fallback bei längerer Pause</label>
            <select id="ap-fallback" v-model="form.fallback_action">
              <option value="none">Keiner</option>
              <option value="playlist">Backup-Playlist starten</option>
              <option value="complete">Broadcast beenden</option>
            </select>
          </div>
          <div v-if="form.fallback_action === 'playlist'" class="field">
            <label for="ap-fb-pl">Backup-Playlist</label>
            <select id="ap-fb-pl" v-model="form.fallback_playlist_id">
              <option value="">Playlist wählen…</option>
              <option v-for="pl in props.playlists" :key="pl.id" :value="pl.id">
                {{ pl.name }}
              </option>
            </select>
          </div>
        </div>

        <div class="settings-grid ap-template-grid">
          <div class="field">
            <label for="ap-title-tpl">Titel-Vorlage</label>
            <input id="ap-title-tpl" v-model="form.title_template" type="text" maxlength="150" />
            <p class="field-hint">Platzhalter: <code>{streamer}</code>, <code>{handle}</code>, <code>{date}</code>, <code>{time}</code>, <code>{part}</code></p>
          </div>
          <div class="field">
            <label for="ap-desc-tpl">Beschreibungs-Vorlage</label>
            <textarea id="ap-desc-tpl" v-model="form.description_template" rows="2" maxlength="4000"></textarea>
          </div>
        </div>

        <div class="settings-grid">
          <ToggleField
            v-model="form.update_metadata_on_switch"
            label="Metadaten bei Streamer-Wechsel aktualisieren"
            description="Passt Titel & Beschreibung im laufenden Show-Broadcast an."
          />
          <ToggleField
            v-model="form.auto_complete_on_stop"
            label="Broadcast bei Idle automatisch beenden"
            description="Nach Ablauf der Offline-Grace-Time."
          />
        </div>

        <div class="ap-save-row">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="saveAutopilotConfig">
            Regeln speichern
          </button>
        </div>
      </div>

      <!-- Optional AI Agent Panel -->
      <div class="ap-panel">
        <div class="card-head">
          <div>
            <h3 class="ap-subhead">Optionaler KI-Agent</h3>
            <p class="field-hint">Unterstützt Titel, Beschreibungen und Entscheidungen. Fällt bei Ausfall automatisch auf Templates zurück.</p>
          </div>
          <ToggleField
            v-model="aiForm.enabled"
            label="KI-Agent aktiv"
            description="Für Autopilot & Workflows."
          />
        </div>

        <div class="settings-grid">
          <div class="field">
            <label for="ai-provider">Provider</label>
            <select id="ai-provider" v-model="aiForm.provider">
              <option value="openai">OpenAI</option>
              <option value="gemini">Google Gemini</option>
              <option value="anthropic">Anthropic Claude</option>
              <option value="ollama">Ollama (Lokal)</option>
              <option value="custom">Custom OpenAI-Kompatibel</option>
            </select>
          </div>
          <div class="field">
            <label for="ai-model">Modell</label>
            <input id="ai-model" v-model="aiForm.model" type="text" placeholder="gpt-4o-mini / gemini-2.5-flash" />
          </div>
          <div v-if="aiForm.provider !== 'ollama'" class="field">
            <label for="ai-key">API-Key</label>
            <div class="input-badge-row">
              <input
                id="ai-key"
                v-model="aiKeyInput"
                type="password"
                autocomplete="new-password"
                :placeholder="aiKeySet ? 'Gespeichert – zum Ändern neu eingeben' : 'sk-... / AIza...'"
              />
              <button
                v-if="aiKeySet"
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="aiSaving"
                @click="saveAiConfig({ clearKey: true })"
              >
                Löschen
              </button>
            </div>
          </div>
          <div v-if="aiForm.provider === 'ollama' || aiForm.provider === 'custom'" class="field">
            <label for="ai-url">Base-URL</label>
            <input
              id="ai-url"
              v-model="aiForm.base_url"
              type="url"
              :placeholder="aiForm.provider === 'ollama' ? 'http://127.0.0.1:11434' : 'https://.../v1'"
            />
          </div>
          <div class="field">
            <label for="ai-blocked">Verbotene Wörter (kommagetrennt)</label>
            <input id="ai-blocked" v-model="blockedWordsInput" type="text" placeholder="Wort1, Wort2" />
          </div>
          <div class="field">
            <label for="ai-prompt">Regie-System-Prompt</label>
            <textarea id="ai-prompt" v-model="aiForm.system_prompt" rows="2"></textarea>
          </div>
        </div>

        <div class="ap-save-row">
          <button type="button" class="btn btn-primary btn-sm" :disabled="aiSaving" @click="saveAiConfig()">
            KI-Einstellungen speichern
          </button>
          <button type="button" class="btn btn-secondary btn-sm" :disabled="aiTesting" @click="testAiConnection">
            <span v-if="aiTesting" class="spinner" aria-hidden="true"></span>
            KI-Verbindung testen
          </button>
          <span v-if="aiTestResult" class="small" :class="aiTestResult.ok ? 'text-success' : 'text-danger'">
            {{ aiTestResult.ok ? `OK (${aiTestResult.latency_ms} ms): „${aiTestResult.sample_title}“` : aiTestResult.error }}
          </span>
        </div>
      </div>
    </div>

    <div v-if="showDecisions" class="ap-decisions">
      <p v-if="!autopilot?.decisions.length" class="muted small">Noch keine Autopilot-Entscheidungen protokolliert.</p>
      <div v-for="dec in autopilot?.decisions ?? []" :key="dec.id" class="decision-row">
        <span class="mono small muted">{{ formatDateTime(dec.at) }}</span>
        <span class="badge" :class="dec.source === 'ai' ? 'tone-info' : 'tone-neutral'">
          {{ dec.source === 'ai' ? 'KI' : 'Regel' }}
        </span>
        <span
          class="badge"
          :class="dec.status === 'executed' ? 'tone-success' : dec.status === 'failed' ? 'tone-danger' : 'tone-warning'"
        >
          {{ dec.status }}
        </span>
        <span class="decision-text">
          <strong>{{ dec.summary }}</strong>
          <span v-if="dec.detail" class="muted small"> — {{ dec.detail }}</span>
        </span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.autopilot-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.mode-switch {
  display: inline-flex;
  background: var(--surface-3);
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  padding: 2px;
  gap: 2px;
}
.mode-btn {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  padding: 6px 12px;
  border-radius: var(--radius-control, 3px);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.mode-btn.active {
  background: var(--surface-1);
  color: var(--text);
  box-shadow: inset 0 0 0 1px var(--border-strong, var(--border));
}
.mode-btn.is-auto.active {
  background: var(--accent);
  color: #fff;
}
.proposal-count {
  background: var(--warning);
  color: #111;
  border-radius: var(--radius-pill, 3px);
  padding: 0 5px;
  font-size: 10px;
}
.autopilot-status-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: center;
  justify-content: space-between;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-radius: var(--radius-card, 3px);
  padding: 10px 12px;
  margin-bottom: 10px;
}
.ap-stat {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 140px;
}
.ap-stat-label {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-muted);
}
.ap-stat-val {
  font-size: 12.5px;
  font-weight: 500;
}
.ap-stat-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}
.dry-run-box {
  background: var(--surface-2);
  border: 1px solid var(--accent);
  border-radius: var(--radius-card, 3px);
  padding: 10px 12px;
  margin-bottom: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dry-run-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.dry-run-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}
.proposals-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}
.ap-subhead {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-muted);
  margin: 0 0 6px;
}
.proposal-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  background: var(--surface-2);
  border: 1px solid var(--warning);
  border-radius: var(--radius-card, 3px);
}
.proposal-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.proposal-actions {
  display: flex;
  gap: 6px;
  flex-shrink: 0;
}
.ap-section-toggles {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.ap-config-panels {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 12px;
}
.ap-panel {
  border-top: 1px solid var(--border);
  padding-top: 12px;
}
.ap-template-grid {
  margin-top: 8px;
  margin-bottom: 8px;
}
.ap-save-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 10px;
  flex-wrap: wrap;
}
.ap-decisions {
  margin-top: 10px;
  border-top: 1px solid var(--border);
  padding-top: 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 260px;
  overflow-y: auto;
}
.decision-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  font-size: 12px;
  flex-wrap: wrap;
}
.text-success {
  color: var(--success);
}
.text-danger {
  color: var(--danger);
}
</style>
