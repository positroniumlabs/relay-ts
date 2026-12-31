<script setup lang="ts">
import { reactive, ref } from 'vue';
import {
  getBuiltInCommandName,
  type ChatbotBuiltInCommandId,
  type ChatbotCommandAliases,
} from '../../../../shared/chatbot-commands.js';
import type { ChatbotSettings } from '../../../../core/config/schema.js';
import { api, errorMessage } from '@/src/api/client';
import type { ChatbotStatusResponse } from '@/src/api/chatbot';
import { pushToast } from '@/src/composables/useToast';

const props = defineProps<{
  prefix: string;
  aliases?: ChatbotCommandAliases;
  currency: string;
  connected: boolean;
  dirty: boolean;
  status?: ChatbotStatusResponse['silvester'];
}>();

const emit = defineEmits<{ changed: [] }>();
const config = defineModel<ChatbotSettings['silvester']>({ required: true });

const busy = ref(false);
const tipp = reactive({
  metric: 'viewers' as 'viewers' | 'gifts',
  mode: 'duration' as 'duration' | 'midnight',
  minutes: 5,
  prize: 250,
});
const prostTitle = ref('Silvester-Anstoßen!');

function cmd(id: ChatbotBuiltInCommandId): string {
  return `${props.prefix}${getBuiltInCommandName(id, props.aliases)}`;
}

async function fireBurst(kind: 'firework' | 'mega_salvo' | 'champagne'): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await api.overlays.triggerSilvesterBurst({
      kind,
      label: kind === 'mega_salvo' ? '🎇 PROST 2027! 🎆' : kind === 'champagne' ? '🥂 PROST!' : '🎆 SILVESTER',
      count: kind === 'mega_salvo' ? 6 : 2,
    });
    pushToast('Silvester-Effekt im Overlay ausgelöst.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}

async function startProst(): Promise<void> {
  if (busy.value || !props.connected || props.dirty) return;
  busy.value = true;
  try {
    await api.chatbot.startSilvesterProst({
      title: prostTitle.value.trim() || 'Silvester-Anstoßen!',
      seconds: config.value.prost_window_seconds,
      bonus: config.value.prost_bonus,
    });
    pushToast('Silvester-Prost-Runde gestartet!', 'success');
    emit('changed');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}

async function startTipp(): Promise<void> {
  if (busy.value || !props.connected || props.dirty) return;
  busy.value = true;
  try {
    await api.chatbot.startSilvesterTipp({
      metric: tipp.metric,
      mode: tipp.mode,
      seconds: tipp.mode === 'duration' ? Math.max(30, Math.round(tipp.minutes * 60)) : undefined,
      prize: tipp.prize || config.value.tipp_prize,
    });
    pushToast('Silvester-Live-Raum-Tippspiel gestartet!', 'success');
    emit('changed');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}

async function stopTipp(resolve: boolean): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  try {
    await api.chatbot.stopSilvesterTipp(resolve);
    pushToast(
      resolve ? 'Tippspiel aufgelöst & Gewinner ausgezahlt.' : 'Tippspiel abgebrochen.',
      'success',
    );
    emit('changed');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <details class="alias-panel silvester-panel" open>
    <summary>
      🎆 Silvester-Special &amp; Live-Raum-Spiele
      <span v-if="status?.gift_rush_active" class="silvester-pill">⚡ Gift-Rausch aktiv</span>
      <span v-if="status?.prost?.active" class="silvester-pill">🥂 Prost läuft ({{ status.prost.participants }})</span>
      <span v-if="status?.tipp?.active" class="silvester-pill">🎯 Tipp läuft ({{ status.tipp.entries }})</span>
    </summary>

    <div class="silvester-top">
      <label class="toggle-row">
        <input v-model="config.enabled" type="checkbox" />
        <strong>Silvester-Spiele aktivieren</strong>
      </label>
      <div class="silvester-actions">
        <button type="button" class="hw-btn sm" :disabled="busy" @click="fireBurst('firework')">
          🎆 Rakete zünden
        </button>
        <button type="button" class="hw-btn sm" :disabled="busy" @click="fireBurst('mega_salvo')">
          🎇 Mega-Salve
        </button>
        <button type="button" class="hw-btn sm" :disabled="busy" @click="fireBurst('champagne')">
          🥂 Sekt-Funken
        </button>
      </div>
    </div>

    <div class="silvester-grid">
      <div class="silvester-box">
        <label class="toggle-row">
          <input v-model="config.rakete" type="checkbox" />
          <strong>{{ cmd('rakete') }} · Feuerwerk-Rakete</strong>
        </label>
        <div class="form-grid">
          <label>
            <span>Kosten ({{ currency }})</span>
            <input v-model.number="config.rakete_cost" type="number" min="0" max="100000" class="hw-input" />
          </label>
          <label>
            <span>Mega-Salve ab</span>
            <input v-model.number="config.rakete_salvo_goal" type="number" min="2" max="100" class="hw-input" />
          </label>
          <label>
            <span>Salven-Bonus</span>
            <input v-model.number="config.rakete_salvo_bonus" type="number" min="0" max="100000" class="hw-input" />
          </label>
        </div>
        <div class="barometer-wrap" aria-label="Mega-Salven-Barometer">
          <div class="barometer-head">
            <span>Mega-Salven-Barometer</span>
            <span class="mono">
              {{ status?.rakete_count ?? 0 }} / {{ status?.rakete_goal ?? config.rakete_salvo_goal }}
            </span>
          </div>
          <div class="barometer-track" :class="{ 'is-rush': status?.gift_rush_active }">
            <div
              class="barometer-fill"
              :style="{
                width: `${Math.min(100, Math.round(((status?.rakete_count ?? 0) / Math.max(1, status?.rakete_goal ?? config.rakete_salvo_goal)) * 100))}%`,
              }"
            />
          </div>
        </div>
        <p class="muted small">
          Als Stream-Balken verfügbar im Overlay-Studio unter <strong>Vorlagen → „Silvester Raketen-Barometer“</strong>.
          Nach TikTok-Gifts läuft 30 s lang der <strong>Gift-Rausch</strong> mit doppelter Sternschnuppen-Chance!
        </p>
      </div>

      <div class="silvester-box">
        <label class="toggle-row">
          <input v-model="config.prost" type="checkbox" />
          <strong>{{ cmd('prost') }} · Mitternachts-Anstoßen</strong>
        </label>
        <div class="form-grid">
          <label>
            <span>Basis-Bonus</span>
            <input v-model.number="config.prost_bonus" type="number" min="1" max="100000" class="hw-input" />
          </label>
          <label>
            <span>Fenster (s)</span>
            <input v-model.number="config.prost_window_seconds" type="number" min="15" max="300" class="hw-input" />
          </label>
        </div>
        <label class="toggle-row">
          <input v-model="config.prost_midnight_auto" type="checkbox" />
          <span>Automatisch um 00:00 starten (2× Bonus)</span>
        </label>
        <div class="silvester-inline">
          <input v-model="prostTitle" type="text" maxlength="60" class="hw-input" placeholder="Anlass" />
          <button
            type="button"
            class="hw-btn sm"
            :disabled="busy || dirty || !connected || !config.enabled || !config.prost || Boolean(status?.prost?.active)"
            @click="startProst"
          >
            🥂 Prost starten
          </button>
        </div>
        <p class="muted small">
          Bonus steigt automatisch mit der aktuellen TikTok-Zuschauerzahl (+1 pro 25 Zuschauer).
        </p>
      </div>

      <div class="silvester-box">
        <label class="toggle-row">
          <input v-model="config.orakel" type="checkbox" />
          <strong>{{ cmd('orakel') }} · Bleigießen-Orakel</strong>
        </label>
        <div class="form-grid">
          <label>
            <span>Cooldown (Min.)</span>
            <input v-model.number="config.orakel_cooldown_minutes" type="number" min="1" max="180" class="hw-input" />
          </label>
          <label>
            <span>Max. Glücks-Bonus</span>
            <input v-model.number="config.orakel_max_bonus" type="number" min="0" max="10000" class="hw-input" />
          </label>
        </div>
        <p class="muted small">
          12 klassische Silvester-Figuren (Krone, Kleeblatt, Rakete …) mit Live-Raum-Prophezeiung und kleinem Punkte-Bonus. Auch als <code>{{ prefix }}bleigießen</code> nutzbar.
        </p>
      </div>

      <div class="silvester-box">
        <label class="toggle-row">
          <input v-model="config.silvestertipp" type="checkbox" />
          <strong>{{ cmd('silvestertipp') }} · Live-Raum-Tipp</strong>
        </label>
        <div class="form-grid">
          <label>
            <span>Metrik</span>
            <select v-model="tipp.metric" class="hw-input">
              <option value="viewers">TikTok-Zuschauer im Live-Raum</option>
              <option value="gifts">Empfangene TikTok-Gifts</option>
            </select>
          </label>
          <label>
            <span>Ziel</span>
            <select v-model="tipp.mode" class="hw-input">
              <option value="duration">Feste Dauer (Min.)</option>
              <option value="midnight">Bis Mitternacht (00:00)</option>
            </select>
          </label>
          <label v-if="tipp.mode === 'duration'">
            <span>Dauer (Min.)</span>
            <input v-model.number="tipp.minutes" type="number" min="1" max="60" class="hw-input" />
          </label>
          <label>
            <span>Preis ({{ currency }})</span>
            <input v-model.number="tipp.prize" type="number" min="1" max="1000000" class="hw-input" />
          </label>
        </div>
        <div class="silvester-actions">
          <button
            v-if="!status?.tipp?.active"
            type="button"
            class="hw-btn sm"
            :disabled="busy || dirty || !connected || !config.enabled || !config.silvestertipp"
            @click="startTipp"
          >
            🎯 Live-Raum-Tipp starten
          </button>
          <template v-else>
            <button type="button" class="hw-btn sm" :disabled="busy" @click="stopTipp(true)">
              🏆 Jetzt auswerten ({{ status.tipp.entries }} Tipps · Stand: {{ status.tipp.current_value }})
            </button>
            <button type="button" class="hw-btn sm" :disabled="busy" @click="stopTipp(false)">
              Abbrechen
            </button>
          </template>
        </div>
        <p v-if="dirty" class="muted small">Vor dem Start erst Chatbot-Änderungen speichern.</p>
      </div>
    </div>
  </details>
</template>

<style scoped>
.silvester-panel {
  border-color: rgba(245, 158, 11, 0.35);
}

.silvester-pill {
  display: inline-block;
  margin-left: 8px;
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 0.72rem;
  font-weight: 600;
  background: rgba(245, 158, 11, 0.16);
  color: #fde047;
  border: 1px solid rgba(245, 158, 11, 0.45);
}

.silvester-top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 10px 0;
}

.silvester-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.silvester-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 10px;
}

.silvester-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border-radius: 3px;
  background: rgba(15, 23, 42, 0.45);
  border: 1px solid rgba(148, 163, 184, 0.18);
}

.silvester-inline {
  display: flex;
  gap: 8px;
  align-items: center;
}

.silvester-inline .hw-input {
  flex: 1;
  min-width: 0;
}

.barometer-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.barometer-head {
  display: flex;
  justify-content: space-between;
  font-size: 0.78rem;
  color: #fde68a;
}

.barometer-track {
  height: 8px;
  border-radius: 3px;
  background: rgba(255, 255, 255, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.35);
  overflow: hidden;
}

.barometer-track.is-rush {
  border-color: #fde047;
  box-shadow: 0 0 8px rgba(250, 204, 21, 0.45);
}

.barometer-fill {
  height: 100%;
  background: linear-gradient(90deg, #f59e0b, #fde047);
  transition: width 0.25s ease;
}
</style>
