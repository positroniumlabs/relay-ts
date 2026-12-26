<script setup lang="ts">
import { formatChatbotPoints } from '../../../../shared/chatbot-points.js';
import { computed, nextTick, onMounted, reactive, ref } from 'vue';
import type { ChatbotCommunitySettings } from '../../../../core/config/schema.js';
import {
  chatbotShopNameKey, MAX_CHATBOT_SHOP_ALIAS_LENGTH, MAX_CHATBOT_SHOP_ITEMS, MAX_CHATBOT_SHOP_NAME_LENGTH,
} from '../../../../shared/chatbot-shop.js';
import { api } from '@/src/api/client';

defineProps<{ currency: string; shopCommand: string; redeemCommand: string }>();
const config = defineModel<ChatbotCommunitySettings>({ required: true });
type Item = ChatbotCommunitySettings['shop'][number];
type RewardKind = NonNullable<ChatbotCommunitySettings['goal_reward']>['kind'];
const targets = reactive<Record<RewardKind, { id: string; name: string }[]>>({
  sound: [],
  alert: [],
  scene: [],
});
const targetError = ref('');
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

onMounted(loadTargets);

const kinds = { sound: 'Sound', alert: 'Overlay-Alert' };
const search = ref('');
const filter = ref('');
const editor = ref<HTMLDialogElement>();
const draft = ref<Item>();
const editing = ref(-1);

function targetName(item: Item) {
  return targets[item.kind].find(target => target.id === item.target_id)?.name;
}

const rows = computed(() => {
  const query = chatbotShopNameKey(search.value);
  return config.value.shop.map((item, index) => ({ item, index, reward: targetName(item) }))
    .filter(({ item, reward }) => (!filter.value || item.kind === filter.value)
      && [item.name, item.alias, reward ?? ''].some(value => chatbotShopNameKey(value).includes(query)));
});

function resetFilters() {
  filter.value = '';
  search.value = '';
}

async function edit(index = -1, duplicate = false) {
  const item = config.value.shop[index];
  editing.value = duplicate ? -1 : index;
  draft.value = item ? { ...item } : {
    name: '', alias: '', kind: 'sound', target_id: '', price: 100, cooldown_seconds: 30,
  };
  if (duplicate) {
    draft.value.name = '';
    draft.value.alias = '';
  }
  await nextTick();
  editor.value?.showModal();
}

const conflict = computed(() => {
  if (!draft.value) return '';
  const name = chatbotShopNameKey(draft.value.name);
  const alias = draft.value.alias.toLowerCase();
  if (alias && alias === name) return 'Name und Kürzel müssen unterschiedlich sein.';
  const existing = config.value.shop.find((item, index) => index !== editing.value &&
    [chatbotShopNameKey(item.name), item.alias].some(key => key && (key === name || key === alias)));
  return existing ? 'Name oder Kürzel wird bereits von „' + existing.name + '“ verwendet.' : '';
});

function apply() {
  const item = draft.value;
  if (!item || conflict.value || !item.name.trim() || !targetName(item)) return;
  item.alias = item.alias.toLowerCase();
  if (editing.value < 0) config.value.shop.push(item);
  else config.value.shop[editing.value] = item;
  resetFilters();
  editor.value?.close();
}

function move(index: number, step: number) {
  const shop = config.value.shop;
  const [item] = shop.splice(index, 1);
  if (item) shop.splice(index + step, 0, item);
}

function remove(index: number, name: string) {
  if (window.confirm('„' + name + '“ aus dem Shop entfernen?')) config.value.shop.splice(index, 1);
}
</script>

<template>
  <div class="shop">
    <header>
      <h2>Punkte-Shop <small>{{ config.shop.length }} / {{ MAX_CHATBOT_SHOP_ITEMS }}</small></h2>
      <button class="btn btn-primary" :disabled="config.shop.length >= MAX_CHATBOT_SHOP_ITEMS" @click="edit()">+ Artikel hinzufügen</button>
    </header>
    <p>Im Chat öffnet <code>{{ shopCommand }}</code> die Übersicht.
      Blättern mit <code>{{ shopCommand }} 2</code>, suchen mit <code>{{ shopCommand }} Applaus</code>
      und Suchergebnisse blättern mit <code>{{ shopCommand }} 2 Applaus</code>.
      Einlösen mit <code>{{ redeemCommand }} &lt;Name oder Kürzel&gt;</code>.</p>
    <div v-if="targetError" role="alert">{{ targetError }} <button class="btn" @click="loadTargets">Erneut laden</button></div>
    <div v-if="config.shop.length || search || filter" class="filters">
      <input v-model="search" type="search" aria-label="Artikel suchen" placeholder="Name, Kürzel oder Belohnung suchen" />
      <select v-model="filter" aria-label="Artikeltyp">
        <option value="">Alle Typen</option>
        <option v-for="(label, kind) in kinds" :key="kind" :value="kind">{{ label }}</option>
      </select>
    </div>
    <div v-if="!rows.length" class="empty">
      <template v-if="search || filter">
        Keine passenden Artikel.
        <button class="btn" @click="resetFilters">Filter zurücksetzen</button>
      </template>
      <template v-else>
        <strong>Der Shop ist leer.</strong>
        <p>Füge einen Sound oder Overlay-Alert hinzu, den Zuschauer mit {{ currency }} einlösen können.</p>
      </template>
    </div>
    <ol v-else>
      <li v-for="{ item, index, reward } in rows" :key="item.name">
        <div class="identity">
          <small>#{{ index + 1 }}</small>
          <div><strong>{{ item.name }}</strong><code>{{ redeemCommand }} {{ item.alias || item.name }}</code></div>
        </div>
        <div><small>{{ kinds[item.kind] }}</small><span :class="{ warning: !reward }">{{ reward ?? 'Belohnung fehlt' }}</span></div>
        <div><strong>{{ formatChatbotPoints(item.price) }} {{ currency }}</strong><small>{{ item.cooldown_seconds }} s Cooldown</small></div>
        <div class="actions">
          <template v-if="!filter && !search">
            <button class="btn" :aria-label="item.name + ' nach oben'" :disabled="!index" @click="move(index, -1)">↑</button>
            <button class="btn" :aria-label="item.name + ' nach unten'" :disabled="index === config.shop.length - 1" @click="move(index, 1)">↓</button>
          </template>
          <button class="btn" @click="edit(index)">Bearbeiten</button>
          <button class="btn" :disabled="config.shop.length >= MAX_CHATBOT_SHOP_ITEMS" @click="edit(index, true)">Duplizieren</button>
          <button class="btn warning" @click="remove(index, item.name)">Entfernen</button>
        </div>
      </li>
    </ol>
    <details>
      <summary>Gemeinschaftsziel · {{ config.goal_reward ? 'Belohnung bearbeiten' : 'Belohnung festlegen' }}</summary>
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

    <dialog ref="editor" aria-labelledby="shop-title" @close="draft = undefined">
      <form v-if="draft" @submit.prevent="apply">
        <h2 id="shop-title">{{ editing < 0 ? 'Neuer Artikel' : 'Artikel bearbeiten' }}</h2>
        <div class="editor">
          <label>Artikelname
            <input v-model.trim="draft.name" autofocus required :maxlength="MAX_CHATBOT_SHOP_NAME_LENGTH" placeholder="z. B. Applaus" />
          </label>
          <label>Kürzel (optional)
            <input v-model.trim="draft.alias" :maxlength="MAX_CHATBOT_SHOP_ALIAS_LENGTH" pattern="[a-zA-Z0-9_\-]*" title="Buchstaben A–Z, Ziffern, _ oder -" placeholder="z. B. clap" />
          </label>
          <label>Typ
            <select v-model="draft.kind" @change="draft.target_id = ''">
              <option v-for="(label, kind) in kinds" :key="kind" :value="kind">{{ label }}</option>
            </select>
          </label>
          <label>Belohnung
            <select v-model="draft.target_id" required>
              <option value="">Auswählen</option>
              <option v-for="target in targets[draft.kind]" :key="target.id" :value="target.id">{{ target.name }}</option>
            </select>
          </label>
          <label>Preis in {{ currency }} <input v-model.number="draft.price" type="number" min="1" max="1000000" required /></label>
          <label>Cooldown (Sekunden) <input v-model.number="draft.cooldown_seconds" type="number" min="5" max="3600" required /></label>
        </div>
        <p v-if="conflict" role="alert" class="warning">{{ conflict }}</p>
        <p v-if="!targets[draft.kind].length" class="warning">Lege zuerst {{ draft.kind === 'sound' ? 'einen Sound im Soundboard' : 'einen Overlay-Alert' }} an.</p>
        <p v-else-if="draft.target_id && !targetName(draft)" class="warning">Bitte wähle eine neue Belohnung.</p>
        <p v-else>Im Chat <code>{{ redeemCommand }} {{ draft.alias.toLowerCase() || draft.name || '&lt;Name&gt;' }}</code></p>
        <footer>
          <button type="button" class="btn" @click="editor?.close()">Abbrechen</button>
          <button type="submit" class="btn btn-primary" :disabled="!!conflict || !targetName(draft) || !draft.name.trim()">Übernehmen</button>
        </footer>
      </form>
    </dialog>
  </div>
</template>

<style scoped>
.shop { display: grid; gap: 14px; font-size: .86rem; grid-template-columns: minmax(0, 1fr); }
header, footer, .actions, .filters, .identity { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
header { justify-content: space-between; }
h2, p, ol { margin: 0; }
h2 { font-size: 1rem; }
p, small { color: var(--text-muted); }
small, code { font-size: .78rem; }
code { color: var(--accent-text); }
li small, li code { display: block; }
.filters input { flex: 1 1 220px; }
.filters select { flex: 0 1 160px; }
ol { list-style: none; padding: 0; }
li {
  display: grid;
  grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr) minmax(0, .8fr) auto;
  align-items: center;
  gap: 12px;
  padding: 14px 8px;
  border-top: 1px solid var(--border);
  line-height: 1.55;
}
li:hover { background: var(--surface-2); }
.identity { flex-wrap: nowrap; gap: 14px; }
.identity > small { font-variant-numeric: tabular-nums; min-width: 3ch; }
.actions { gap: 5px; }
.btn { white-space: normal; height: auto; min-height: 36px; padding: 6px 10px; font-size: .8rem; }
.warning { color: var(--warning); }
.empty { padding: 32px 12px; text-align: center; background: var(--bg-soft); }
.empty p { margin-top: 6px; }
summary { cursor: pointer; color: var(--text-muted); padding-block: 10px; }
dialog {
  margin: auto;
  width: min(540px, 94vw);
  padding: clamp(12px, 3vw, 22px);
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-card);
  max-height: 92dvh;
  overflow-wrap: anywhere;
}
dialog::backdrop { background: rgb(0 0 0 / 65%); }
.editor { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr)); gap: 14px; margin-block: 16px; align-items: end; }
label { display: grid; gap: 5px; font-size: .8rem; min-width: 0; }
input, select {
  min-width: 0;
  max-width: 100%;
  padding: 8px;
  color: var(--text);
  background: var(--bg-soft);
  border: 1px solid var(--border-input);
  border-radius: var(--radius-control);
}
footer { justify-content: flex-end; margin-top: 18px; }
@container (max-width: 990px) {
  li { grid-template-columns: 1.2fr 1fr 1fr; }
  .actions { grid-column: 1 / -1; }
}
@container (max-width: 570px) {
  li { grid-template-columns: repeat(2, minmax(0, 1fr)); padding-inline: 0; }
  .identity { grid-column: 1 / -1; }
  .btn, input, select { min-height: 42px; }
  .actions button { flex: 1; }
  .filters select, header button { flex: 1 1 100%; }
}
</style>
