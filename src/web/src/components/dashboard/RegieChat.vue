<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { api } from '@/src/api/client';
import { store } from '@/src/composables/useStore';
import { pushToast } from '@/src/composables/useToast';
import type { ChatPlatform } from '../../../../shared/regie-chat.js';

const chat = computed(() => store.regieChat);
const platforms = { tiktok: 'TikTok', youtube: 'YouTube' };
const states = {
  stopped: 'Warte auf Broadcast', connecting: 'Verbinde …', connected: 'Verbunden',
  degraded: 'Verbindung gestört', ended: 'Livechat beendet',
};
const saving = ref(false);
const filter = ref('');
const highlights = ref(false);
const list = ref<HTMLElement>();
const paused = ref(false);
const time = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const sources = computed(() => {
  const values = new Map<string, string>();
  for (const m of chat.value?.messages ?? []) {
    values.set(m.platform + m.source, platforms[m.platform] + ' · ' + m.source);
  }
  return values;
});
const messages = computed(() => (chat.value?.messages ?? []).filter(m =>
  (!filter.value || filter.value === m.platform + m.source) && (!highlights.value || m.badges.length),
));

async function toggle(platform: ChatPlatform) {
  if (!chat.value) return;
  saving.value = true;
  try {
    await api.chatbot.setRegieChat(platform, !chat.value.enabled[platform]);
  } catch {
    pushToast('Regie-Chat konnte nicht gespeichert werden.', 'error');
  } finally {
    saving.value = false;
  }
}

function latest() {
  paused.value = false;
  if (list.value) list.value.scrollTop = list.value.scrollHeight;
}
function scroll() {
  const el = list.value;
  if (el) paused.value = el.scrollHeight - el.scrollTop - el.clientHeight > 12;
}
watch(sources, value => {
  if (!value.has(filter.value)) filter.value = '';
});
watch([filter, highlights], latest, { flush: 'post' });
watch([messages, list], () => { if (!paused.value) latest(); }, { flush: 'post' });
</script>

<template>
  <section v-if="chat" class="rack-section regie" aria-label="Regie-Chat">
    <div class="controls">
      <strong>Regie-Chat</strong>
      <button v-for="(label, key) in platforms" :key="key" type="button"
        :disabled="saving || !store.sseConnected" :aria-pressed="chat.enabled[key]"
        :title="label + ' für alle Cockpits ein- oder ausschalten'" @click="toggle(key)">
        {{ label }} {{ chat.enabled[key] ? 'an' : 'aus' }}
      </button>
    </div>
    <template v-if="chat.enabled.tiktok || chat.enabled.youtube">
      <small v-if="!store.sseConnected">Verbindung unterbrochen</small>
      <small v-else-if="chat.enabled.youtube">YouTube · {{ states[chat.youtubeState] }}</small>
      <div class="controls">
        <select v-model="filter" aria-label="Chatquelle">
          <option value="">Alle Quellen</option>
          <option v-for="[key, label] in sources" :key="key" :value="key">{{ label }}</option>
        </select>
        <button type="button" :aria-pressed="highlights" @click="highlights = !highlights">Mit Badge</button>
      </div>
      <div ref="list" class="feed" role="log" aria-label="Chatverlauf" tabindex="0" @scroll="scroll">
        <small v-if="!messages.length">Noch keine passenden Nachrichten</small>
        <article v-for="m in messages" :key="m.id">
          <time class="mono">{{ time.format(m.at) }}</time>
          <b :class="m.platform">{{ platforms[m.platform] }}</b>
          <span v-if="m.platform === 'tiktok'">{{ m.source }}</span>
          <div><strong>{{ m.author }}</strong> <em v-for="(badge, i) in m.badges" :key="i">{{ badge }} </em>{{ m.text }}</div>
        </article>
      </div>
      <button v-if="paused" type="button" @click="latest">↓ Zu den neuesten Nachrichten</button>
    </template>
  </section>
</template>

<style scoped>
.regie { display: grid; gap: 7px; grid-template-columns: minmax(0, 1fr); font-size: 12px; }
.controls { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; }
.controls strong { margin-right: auto; }
button, select {
  background: var(--surface, #202630); color: var(--text); border: 1px solid var(--border, #414957);
  border-radius: var(--radius-control); padding: 5px; font: inherit; cursor: pointer;
}
button[aria-pressed="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 22%, transparent); }
select { min-width: 0; flex: 1; }
.feed { height: 245px; overflow-y: auto; overscroll-behavior: contain; background: #10141b; color: #e4e9f2; padding: 0 7px; }
article { padding: 6px 0; overflow-wrap: anywhere; line-height: 1.5; border-bottom: 1px solid #2d3542; }
small, time, article span { color: var(--text-dim); font-size: 11px; }
b { font-size: 10px; margin: 0 5px; }
.tiktok { color: #65ddd4; }
.youtube { color: #ff9696; }
em { color: #fdca73; font-style: normal; font-size: 11px; }
</style>
