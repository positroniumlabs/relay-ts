<script setup lang="ts">
import { reactive, ref } from 'vue';
import {
  getBuiltInCommandName,
  type ChatbotBuiltInCommandId,
  type ChatbotCommandAliases,
} from '../../../../shared/chatbot-commands.js';
import type { ChatbotCommunitySettings } from '../../../../core/config/schema.js';
import { api, errorMessage } from '@/src/api/client';
import type { ChatbotStatusResponse } from '@/src/api/chatbot';
import { pushToast } from '@/src/composables/useToast';

const props = defineProps<{
  showCommands: boolean;
  prefix: string;
  aliases?: ChatbotCommandAliases;
  connected: boolean;
  status: ChatbotStatusResponse['community'];
}>();
function cmd(id: ChatbotBuiltInCommandId): string {
  return `${props.prefix}${getBuiltInCommandName(id, props.aliases)}`;
}
const emit = defineEmits<{ quizStarted: [] }>();
const config = defineModel<ChatbotCommunitySettings>({ required: true });
const quiz = reactive({
  question: '',
  choices: ['', '', ''],
  answer: 'A' as 'A' | 'B' | 'C',
  seconds: 45,
  prize: 50,
  fastest_bonus: 0,
});
const quizStarting = ref(false);
const outputOptions = [
  { value: 'default', label: 'Standard' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'chat', label: 'YouTube-Chat' },
  { value: 'both', label: 'Overlay + Chat' },
];

async function startQuiz() {
  if (quizStarting.value || !props.connected || props.status?.round) return;
  quizStarting.value = true;
  try {
    await api.chatbot.startQuiz({ ...quiz, choices: [...quiz.choices] });
    pushToast('Quiz gestartet.', 'success');
    emit('quizStarted');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    quizStarting.value = false;
  }
}
</script>

<template>
  <div class="community-settings">
    <section v-show="!showCommands">
      <h3>Chatspiele</h3>
      <p v-if="status?.round" aria-live="polite">
        Runde aktiv · {{ status.round.participants }} Teilnehmende · Ende um
        {{ new Date(status.round.ends_at_ms).toLocaleTimeString('de-DE') }}
      </p>
      <p v-if="status?.goal" aria-live="polite">
        Gemeinschaftsziel · {{ status.goal.pledged }} / {{ status.goal.target }}
      </p>
      <dl class="command-list">
        <dt>Schätzrunde</dt>
        <dd><code>{{ cmd('schaetzenstart') }} 45 100 1 50</code> (Sekunden, Gewinn, Minimum, Maximum) · <code>{{ cmd('tipp') }} 25</code></dd>
        <dt>Verlosung</dt>
        <dd><code>{{ cmd('verlosungstart') }} 45 100</code> (Sekunden, Gewinn, optional Preisname) · <code>{{ cmd('los') }}</code></dd>
        <dt>Duell</dt>
        <dd><code>{{ cmd('duell') }} @Name 100</code> · <code>{{ cmd('annehmen') }}</code></dd>
        <dt>Gemeinschaftsziel</dt>
        <dd><code>{{ cmd('zielstart') }} 1000</code> · <code>{{ cmd('spenden') }} 50</code> · <code>{{ cmd('ziel') }}</code></dd>
      </dl>
      <p class="hint">
        Berechtigte Kanäle starten Schätzrunden, Verlosungen und Gemeinschaftsziele.
        Abbrechen mit <code>{{ cmd('rundeabbruch') }}</code> oder <code>{{ cmd('zielabbruch') }}</code>.
        Zusagen werden bei Zielerreichung abgebucht.
      </p>
    </section>

    <details v-show="!showCommands">
      <summary>Quiz starten</summary>
      <form class="editor" @submit.prevent="startQuiz">
        <label class="wide">Frage <input v-model.trim="quiz.question" maxlength="100" required /></label>
        <label v-for="(letter, index) in ['A', 'B', 'C']" :key="letter">
          Antwort {{ letter }}
          <input v-model.trim="quiz.choices[index]" maxlength="40" required />
        </label>
        <label>Richtige Antwort
          <select v-model="quiz.answer"><option>A</option><option>B</option><option>C</option></select>
        </label>
        <label>Rundendauer (s) <input v-model.number="quiz.seconds" type="number" min="5" max="300" required /></label>
        <label>Punkte pro richtiger Antwort <input v-model.number="quiz.prize" type="number" min="0" max="1000000" required /></label>
        <label>Bonus für die schnellste richtige Antwort
          <input v-model.number="quiz.fastest_bonus" type="number" min="0" max="1000000" required />
        </label>
        <p class="hint wide">Teilnahme mit <code>{{ cmd('antwort') }} B</code>. Frage und Antworten zusammen maximal 135 Zeichen. Die richtige Antwort erscheint erst bei der Auflösung.</p>
        <button type="submit" class="btn btn-primary" :disabled="quizStarting || !connected || Boolean(status?.round)">Quiz starten</button>
      </form>
    </details>

    <section v-show="showCommands">
      <h3>Eigene Befehle und Timer</h3>
      <div v-for="(command, index) in config.commands" :key="index" class="editor">
        <label>Befehl ohne Präfix <input v-model.trim="command.name" maxlength="24" placeholder="regeln" /></label>
        <label>Antwort <input v-model.trim="command.text" maxlength="300" /></label>
        <label>Ausgabe
          <select v-model="command.output">
            <option v-for="option in outputOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
        <button type="button" class="btn btn-ghost" @click="config.commands.splice(index, 1)">Befehl entfernen</button>
      </div>
      <button type="button" class="btn btn-ghost" :disabled="config.commands.length >= 30"
        @click="config.commands.push({ name: '', text: '', output: 'default' })">Befehl hinzufügen</button>

      <div v-for="(timer, index) in config.timers" :key="index" class="editor">
        <label>Nachricht <input v-model.trim="timer.text" maxlength="300" /></label>
        <label>Intervall (Minuten) <input v-model.number="timer.interval_minutes" type="number" min="1" max="120" /></label>
        <label>Ausgabe
          <select v-model="timer.output">
            <option v-for="option in outputOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
          </select>
        </label>
        <button type="button" class="btn btn-ghost" @click="config.timers.splice(index, 1)">Timer entfernen</button>
      </div>
      <button type="button" class="btn btn-ghost" :disabled="config.timers.length >= 12"
        @click="config.timers.push({ text: '', interval_minutes: 10, output: 'default' })">Timer hinzufügen</button>
    </section>
  </div>
</template>

<style scoped>
.community-settings { display: grid; gap: 12px; min-width: 0; }
details {
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-card, 3px);
}
summary { cursor: pointer; font-weight: 650; }
h3 { margin: 0 0 8px; font-size: 0.9rem; }
.command-list { display: grid; grid-template-columns: auto 1fr; gap: 5px 12px; font-size: 0.8rem; }
dd { margin: 0; overflow-wrap: anywhere; }
.hint { color: var(--text-muted, #94a3b8); font-size: 0.8rem; }
.editor {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
  align-items: end;
  gap: 10px;
  margin-block: 12px;
}
label { min-width: 0; display: grid; gap: 4px; font-size: 0.8rem; }
input, select {
  min-width: 0;
  padding: 7px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--bg-soft);
  color: inherit;
}
.wide { grid-column: 1 / -1; }
.btn { height: auto; min-height: 36px; white-space: normal; }
section > button { margin-top: 8px; max-width: 100%; }
@media (max-width: 640px) {
  .command-list { grid-template-columns: 1fr; }
  dt { margin-top: 8px; }
  input, select { min-height: 42px; }
}
</style>
