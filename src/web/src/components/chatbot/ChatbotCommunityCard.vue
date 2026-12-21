<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue';
import {
  getBuiltInCommandName,
  type ChatbotBuiltInCommandId,
  type ChatbotCommandAliases,
} from '../../../../shared/chatbot-commands.js';
import { MAX_CHATBOT_SHOP_ALIAS_LENGTH, MAX_CHATBOT_SHOP_NAME_LENGTH } from '../../../../shared/chatbot-shop.js';
import type { ChatbotCommunitySettings } from '../../../../core/config/schema.js';
import { api, errorMessage } from '@/src/api/client';
import type { ChatbotStatusResponse } from '@/src/api/chatbot';
import { pushToast } from '@/src/composables/useToast';

const props = defineProps<{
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
type RewardKind = NonNullable<ChatbotCommunitySettings['goal_reward']>['kind'];
const targets = reactive<Record<RewardKind, { id: string; name: string }[]>>({
  sound: [],
  alert: [],
  scene: [],
});
const targetError = ref('');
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

async function loadTargets() {
  const results = await Promise.allSettled([
    api.soundboard.get(),
    api.overlayAlerts.list(),
    api.scenes.list(),
  ]);
  const [sounds, alerts, scenes] = results;
  if (sounds.status === 'fulfilled') targets.sound = sounds.value.sounds;
  if (alerts.status === 'fulfilled') targets.alert = alerts.value.alerts;
  if (scenes.status === 'fulfilled') targets.scene = scenes.value.scenes;
  targetError.value = results.some(({ status }) => status === 'rejected')
    ? 'Einige Belohnungen konnten nicht geladen werden.'
    : '';
}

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

onMounted(loadTargets);
</script>

<template>
  <div class="community-settings">
    <section>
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
        Kanalinhaber und Moderatoren starten Schätzrunden, Verlosungen und Gemeinschaftsziele.
        Abbrechen mit <code>{{ cmd('rundeabbruch') }}</code> oder <code>{{ cmd('zielabbruch') }}</code>.
        Zusagen werden bei Zielerreichung abgebucht.
      </p>
    </section>

    <details>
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

    <details>
      <summary>Eigene Befehle und Timer</summary>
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
    </details>

    <details>
      <summary>Punkte-Shop und Zielbelohnung</summary>
      <p class="hint">Im Chat mit <code>{{ cmd('shop') }}</code> anzeigen und mit <code>{{ cmd('einloesen') }} &lt;Name oder Kürzel&gt;</code> nutzen. Artikelnamen dürfen Umlaute und Leerzeichen enthalten.</p>
      <p v-if="targetError" class="hint">{{ targetError }}</p>
      <div v-for="(item, index) in config.shop" :key="index" class="editor">
        <label>Artikelname <input v-model.trim="item.name" :maxlength="MAX_CHATBOT_SHOP_NAME_LENGTH" /></label>
        <label>Kürzel (optional)
          <input v-model.trim="item.alias" :maxlength="MAX_CHATBOT_SHOP_ALIAS_LENGTH" placeholder="z. B. ls" />
        </label>
        <label>Typ
          <select v-model="item.kind" @change="item.target_id = ''">
            <option value="sound">Sound</option><option value="alert">Overlay-Alert</option>
          </select>
        </label>
        <label>Belohnung
          <select v-model="item.target_id">
            <option value="">Auswählen</option>
            <option v-for="target in targets[item.kind]" :key="target.id" :value="target.id">{{ target.name }}</option>
          </select>
        </label>
        <label>Preis <input v-model.number="item.price" type="number" min="1" max="1000000" /></label>
        <label>Cooldown (s) <input v-model.number="item.cooldown_seconds" type="number" min="5" max="3600" /></label>
        <button type="button" class="btn btn-ghost" @click="config.shop.splice(index, 1)">Artikel entfernen</button>
      </div>
      <button type="button" class="btn btn-ghost" :disabled="config.shop.length >= 30"
        @click="config.shop.push({ name: '', alias: '', kind: 'sound', target_id: '', price: 100, cooldown_seconds: 30 })">Artikel hinzufügen</button>
      <div v-if="config.goal_reward" class="editor">
        <label>Zielbelohnung
          <select v-model="config.goal_reward.kind" @change="config.goal_reward.target_id = ''">
            <option value="sound">Sound</option><option value="alert">Overlay-Alert</option><option value="scene">Szene</option>
          </select>
        </label>
        <label>Auslösen
          <select v-model="config.goal_reward.target_id">
            <option value="">Auswählen</option>
            <option v-for="target in targets[config.goal_reward.kind]" :key="target.id" :value="target.id">{{ target.name }}</option>
          </select>
        </label>
        <button type="button" class="btn btn-ghost" @click="config.goal_reward = null">Zielbelohnung entfernen</button>
      </div>
      <button v-else type="button" class="btn btn-ghost" @click="config.goal_reward = { kind: 'sound', target_id: '' }">Zielbelohnung hinzufügen</button>
    </details>
  </div>
</template>

<style scoped>
.community-settings { display: grid; gap: 12px; margin-block: 16px; }
.community-settings section, details {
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
  background: var(--surface-0, #111827);
  color: inherit;
}
.wide { grid-column: 1 / -1; }
details > button { margin: 8px 8px 0 0; }
</style>
