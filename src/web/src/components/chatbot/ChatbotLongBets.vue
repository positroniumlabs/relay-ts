<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { LongBet, LongBetAction } from '../../../../shared/longbets.js';
import type { ChatbotBuiltInCommandId } from '../../../../shared/chatbot-commands.js';
import type { ChatbotSettings } from '@/src/api/chatbot';
import { api, errorMessage } from '@/src/api/client';
import { pushToast } from '@/src/composables/useToast';

const config = defineModel<ChatbotSettings['longbets']>({ required: true });
const props = defineProps<{
  bets: LongBet[];
  currency: string;
  command: (id: ChatbotBuiltInCommandId) => string;
}>();
const emit = defineEmits<{ changed: [] }>();
const draft = reactive({ question: '', options: ['Ja', 'Nein'], deadline: '', min: '', max: '' });
const busy = ref(false);
const winners = reactive<Record<number, number>>({});
const states = {
  open: 'Offen',
  locked: 'Gesperrt',
  resolved: 'Aufgelöst',
  cancelled: 'Abgebrochen',
};
const running = (b: LongBet) => b.status === 'open' || b.status === 'locked';
const sorted = computed(() =>
  [...props.bets].sort((a, b) => Number(running(b)) - Number(running(a))),
);
async function act(action: LongBetAction) {
  if (busy.value) return;
  if (
    action.action === 'cancel' &&
    !window.confirm(`Wette #${action.id} abbrechen und alle Einsätze erstatten?`)
  )
    return;
  if (
    action.action === 'resolve' &&
    !window.confirm(
      `#${action.id} für „${props.bets.find((b) => b.id === action.id)?.options[action.option - 1]}“ endgültig auflösen?`,
    )
  )
    return;
  busy.value = true;
  try {
    const result = await api.chatbot.longBet(action);
    if (action.action === 'create')
      Object.assign(draft, {
        question: '',
        options: ['Ja', 'Nein'],
        deadline: '',
        min: '',
        max: '',
      });
    pushToast(result.message, 'success');
    emit('changed');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    busy.value = false;
  }
}
function create() {
  void act({
    action: 'create',
    question: draft.question,
    options: [...draft.options],
    min: draft.min === '' ? config.value.min : Number(draft.min),
    max: draft.max === '' ? config.value.max : Number(draft.max),
    closes_at: draft.deadline ? new Date(draft.deadline).getTime() : undefined,
  });
}
</script>
<template>
  <section class="bets">
    <article class="card">
      <h2>Langzeitwetten</h2>
      <div class="fields">
        <label
          ><span>Chat-Annahme</span
          ><span><input type="checkbox" v-model="config.enabled" /> Aktiviert</span></label
        >
        <label
          >Max. laufende Wetten<input
            class="hw-input"
            v-model.number="config.max_active"
            type="number"
            min="1"
            max="20"
        /></label>
        <label
          >Standard-Minimum<input
            class="hw-input"
            v-model.number="config.min"
            type="number"
            min="1"
        /></label>
        <label
          >Standard-Maximum<input
            class="hw-input"
            v-model.number="config.max"
            type="number"
            min="1"
        /></label>
        <label
          >Bot-Antworten<select class="hw-input" v-model="config.output_mode">
            <option value="inherit">Wie Chatbot</option>
            <option value="overlay">Overlay</option>
            <option value="chat">Chat</option>
            <option value="both">Beides</option>
          </select></label
        >
      </div>
      <p class="muted small">
        {{ command('langwetten') }} [ID] · {{ command('langwette') }} ID Option Einsatz ·
        {{ command('meinewetten') }} · Ein Tipp pro Person. Der Pool wird anteilig verteilt. Bei nur
        einer belegten Option oder ohne Gewinner erhalten alle ihren Einsatz zurück.
      </p>
      <details>
        <summary>Moderation und Overlay</summary>
        <p class="small">
          {{ command('wettadmin') }} create Frage | A | B · lock ID · resolve ID Option · cancel ID
        </p>
        <p class="small">Im Overlay-Studio unter „Ebenen“ die Karte „Langzeitwetten“ hinzufügen.</p>
      </details>
    </article>

    <form v-if="config.enabled" class="card" @submit.prevent="create">
      <h2>Neue Wette</h2>
      <label
        >Frage<input
          class="hw-input"
          v-model="draft.question"
          required
          maxlength="100"
          placeholder="Wer gewinnt das Turnier?"
      /></label>
      <div class="fields">
        <label v-for="(_, i) in draft.options" :key="i"
          >Option {{ i + 1
          }}<input class="hw-input" required maxlength="30" v-model="draft.options[i]"
        /></label>
      </div>
      <div class="actions">
        <button
          class="hw-btn"
          type="button"
          v-if="draft.options.length < 6"
          @click="draft.options.push('')"
        >
          + Option
        </button>
        <button
          class="hw-btn"
          type="button"
          v-if="draft.options.length > 2"
          @click="draft.options.pop()"
        >
          Letzte entfernen
        </button>
      </div>
      <div class="fields">
        <label
          >Annahmeschluss (optional, Ortszeit)<input
            class="hw-input"
            type="datetime-local"
            v-model="draft.deadline"
        /></label>
        <label
          >Minimum<input
            class="hw-input"
            type="number"
            min="1"
            :placeholder="String(config.min)"
            v-model="draft.min"
        /></label>
        <label
          >Maximum<input
            class="hw-input"
            type="number"
            min="1"
            :placeholder="String(config.max)"
            v-model="draft.max"
        /></label>
      </div>
      <button class="hw-btn primary" :disabled="busy">Wette eröffnen</button>
    </form>
    <p v-if="!bets.length" class="muted">Noch keine Langzeitwetten.</p>
    <article class="card" v-for="b in sorted" :key="b.id">
      <div class="actions">
        <span class="pill" :class="{ accent: b.status === 'open' }">{{ states[b.status] }}</span>
        <h2>#{{ b.id }} {{ b.question }}</h2>
      </div>
      <p>
        {{ b.pool }} {{ currency }} · {{ b.participants }} Tipps · Einsatz {{ b.min }}–{{ b.max }}
        <span v-if="b.closes_at">
          · Annahmeschluss {{ new Date(b.closes_at).toLocaleString('de-DE') }}</span
        >
      </p>
      <div class="choice" v-for="(opt, i) in b.options" :key="i">
        <span>{{ i + 1 }} · {{ opt }} {{ b.winner === i + 1 ? '✓' : '' }}</span
        ><progress :max="b.pool || 1" :value="b.totals[i]" /><strong>{{ b.totals[i] }}</strong>
      </div>
      <p v-if="b.refunded">Alle Einsätze erstattet.</p>
      <div v-if="running(b)" class="actions">
        <button
          class="hw-btn"
          v-if="b.status === 'open'"
          :disabled="busy"
          @click="act({ action: 'lock', id: b.id })"
        >
          Sperren
        </button>
        <select class="hw-input" v-model="winners[b.id]" aria-label="Gewinnoption">
          <option disabled :value="undefined">Gewinnoption wählen</option>
          <option v-for="(opt, i) in b.options" :key="i" :value="i + 1">{{ opt }}</option>
        </select>
        <button
          class="hw-btn primary"
          :disabled="busy || !winners[b.id]"
          @click="act({ action: 'resolve', id: b.id, option: winners[b.id]! })"
        >
          Auflösen
        </button>
        <button class="hw-btn" :disabled="busy" @click="act({ action: 'cancel', id: b.id })">
          Abbrechen &amp; erstatten
        </button>
      </div>
    </article>
  </section>
</template>
<style scoped>
.bets,
.card,
label,
.fields,
.choice {
  display: grid;
  gap: 12px;
  min-width: 0;
}
.fields {
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 185px), 1fr));
}
label {
  gap: 6px;
  align-content: start;
}
.actions {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
}
.choice {
  grid-template-columns: minmax(90px, 1fr) 40% auto;
  align-items: center;
}
progress {
  width: 100%;
  accent-color: var(--accent);
  height: 8px;
}
h2,
p {
  margin: 0;
  overflow-wrap: anywhere;
}
span {
  overflow-wrap: anywhere;
}
button {
  justify-self: start;
}
summary {
  cursor: pointer;
}
</style>
