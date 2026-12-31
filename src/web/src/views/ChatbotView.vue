<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, errorMessage } from '@/src/api/client';
import type {
  ChatbotLogEntry,
  ChatbotSettings,
  ChatbotStatusResponse,
  ChatbotUserRecord,
} from '@/src/api/chatbot';
import ChatbotCommandTemplates from '@/src/components/chatbot/ChatbotCommandTemplates.vue';
import ChatbotLongBets from '@/src/components/chatbot/ChatbotLongBets.vue';
import ChatbotShop from '@/src/components/chatbot/ChatbotShop.vue';
import ChatbotCommunityCard from '@/src/components/chatbot/ChatbotCommunityCard.vue';
import ChatbotSilvesterCard from '@/src/components/chatbot/ChatbotSilvesterCard.vue';
import type { ChatbotPointEntry } from '../../../core/chatbot/points-store.js';
import { pushToast } from '@/src/composables/useToast';
import {
  CHATBOT_BUILT_IN_COMMANDS,
  getBuiltInCommandName,
  type ChatbotBuiltInCommandId,
  type ChatbotCommandAliases,
} from '../../../shared/chatbot-commands.js';
import {
  cleanChatbotMessageTemplates,
  type ChatbotMessageTemplates,
} from '../../../shared/chatbot-templates.js';
import { formatChatbotPoints, MAX_CHATBOT_BET, MAX_CHATBOT_POINT_ADJUSTMENT, MAX_CHATBOT_POINTS_PER_INTERVAL } from '../../../shared/chatbot-points.js';

const loading = ref(true);
const saving = ref(false);
const acting = ref(false);
const nightbotBusy = ref(false);
const manualNightbotToken = ref('');
const route = useRoute();
const router = useRouter();
const sections = {
  overview: 'Übersicht', points: 'Punkte', games: 'Spiele', longbets: 'Langzeitwetten',
  commands: 'Befehle', output: 'Ausgabe', shop: 'Shop', wishes: 'Wünsche', settings: 'Einstellungen',
};
const section = ref<keyof typeof sections>(
  route.query.nightbot || route.query.nightbot_error ? 'settings' : 'overview',
);
const status = ref<ChatbotStatusResponse | null>(null);
const form = ref<ChatbotSettings | null>(null);
const allowlistText = ref('');
const adminAllowlistText = ref('');
const blacklistText = ref('');
const leaderboardBlacklistText = ref('');
const manualVideoId = ref('');
const searchQuery = ref('');
const pointsChannelId = ref('');
const pointsHistory = ref<ChatbotPointEntry[] | null>(null);
let historyController: AbortController | undefined;
const pointReasons: Record<string, string> = {
  activity: 'Chat-Aktivität', addpoints: 'Moderation', setpoints: 'Stand gesetzt',
  pk_bet: 'PK-Einsatz', pk_win: 'PK-Auszahlung', coin_rain: 'Coin-Regen',
  give_out: 'Abgegeben (!give)', give_in: 'Erhalten (!give)',
  wunsch: 'Streamer-Wunsch',
  raid: 'Raid-Einsatz', raid_win: 'Raid-Gewinn', daily: 'Tagesbonus', wort: 'Wort-Rätsel',
  silvester_rakete: 'Silvester-Rakete', silvester_salvo: 'Silvester Mega-Salve',
  silvester_prost: 'Silvester-Prost', silvester_orakel: 'Silvester-Orakel',
  silvester_tipp: 'Silvester Live-Raum-Tipp',
  game: 'Spiel', heist: 'Heist', gamble: 'Gamble', slots: 'Slots',
  schätzen: 'Schätzrunde', quiz: 'Quiz', quiz_bonus: 'Quiz-Bonus', verlosung: 'Verlosung',
  duell: 'Duell', ziel: 'Gemeinschaftsziel', shop: 'Shop', refund: 'Erstattung',
};
const pointsDisplayName = ref('');
const pointsAmount = ref<number | ''>('');
const pointsAmountInput = ref<HTMLInputElement | null>(null);
const pointsAction = ref<'add' | 'remove' | 'set'>('add');
const savingPoints = ref(false);
const activePrefix = computed(() => form.value?.command_prefix ?? status.value?.settings?.command_prefix ?? '!');
const customTemplateCount = computed(() =>
  Object.keys(cleanChatbotMessageTemplates(form.value?.command_templates)).length,
);
const activeAliases = computed(() => form.value?.command_aliases ?? status.value?.settings?.command_aliases);
function cmdLabel(id: ChatbotBuiltInCommandId): string {
  return `${activePrefix.value}${getBuiltInCommandName(id, activeAliases.value)}`;
}
const pointsCommand = computed(() => cmdLabel('addpoints'));
const giveCommand = computed(() => cmdLabel('give'));
const minPointsAmount = computed(() => pointsAction.value === 'set' ? 0 : 1);
const canSavePoints = computed(() =>
  pointsChannelId.value.trim().length > 0 &&
  typeof pointsAmount.value === 'number' &&
  Number.isInteger(pointsAmount.value) &&
  pointsAmount.value >= minPointsAmount.value &&
  pointsAmount.value <= MAX_CHATBOT_POINT_ADJUSTMENT,
);
const leaderboard = ref<ChatbotUserRecord[]>([]);
const logs = ref<ChatbotLogEntry[]>([]);
const errorText = ref('');
const testPreviewUrl = ref('');
let pollTimer: ReturnType<typeof setInterval> | null = null;

const readerLabel = computed(() => {
  const s = status.value?.reader_state ?? 'stopped';
  switch (s) {
    case 'connected':
      return 'Verbunden (InnerTube)';
    case 'connecting':
      return 'Verbinde…';
    case 'degraded':
      return 'Eingeschränkt';
    case 'ended':
      return 'Chat beendet';
    default:
      return 'Gestoppt';
  }
});

const readerClass = computed(() => {
  const s = status.value?.reader_state ?? 'stopped';
  if (s === 'connected') return 'ok';
  if (s === 'connecting') return 'warn';
  if (s === 'degraded') return 'bad';
  return 'muted';
});

const quotaPercent = computed(() => {
  const budget = status.value?.sender.daily_quota_budget ?? 0;
  const used = status.value?.sender.quota_used_today ?? 0;
  if (budget <= 0) return 0;
  return Math.min(100, Math.round((used / budget) * 100));
});

const modeBadge = computed(() => {
  const mode = status.value?.output_mode ?? form.value?.output_mode ?? 'overlay';
  const provider = status.value?.chat_provider ?? form.value?.chat_provider ?? 'youtube_api';
  if (mode === 'overlay') return 'Overlay · 0 Units';
  if (provider === 'nightbot') {
    return mode === 'chat' ? 'Nightbot · 0 YT-Units' : 'Overlay + Nightbot';
  }
  if (mode === 'chat') return 'YouTube-Chat · 20 Units/Msg';
  return 'Overlay + Chat';
});

const nightbotCallbackUrl = computed(() =>
  typeof window !== 'undefined'
    ? `${window.location.origin}/api/chatbot/nightbot/oauth/callback`
    : '/api/chatbot/nightbot/oauth/callback',
);

const nightbotStatusLabel = computed(() => {
  const nb = status.value?.nightbot;
  if (!nb) return 'Nicht verbunden';
  if (nb.connected) {
    const name = nb.account?.display_name || nb.account?.name || 'Verbunden';
    return nb.source === 'manual' ? `Token aktiv (${name})` : `Verbunden (${name})`;
  }
  if (nb.needs_reconnect) return 'Neu verbinden nötig';
  return nb.oauth_configured ? 'Bereit zur Verbindung' : 'Nicht konfiguriert';
});

const nightbotStatusClass = computed(() => {
  const nb = status.value?.nightbot;
  if (nb?.connected) return 'ok';
  if (nb?.needs_reconnect) return 'bad';
  return nb?.oauth_configured ? 'warn' : 'muted';
});

function syncChannelLists(
  settings: Pick<
    ChatbotSettings,
    'allowlist_channels' | 'admin_allowlist_channels' | 'blacklist_channels' | 'leaderboard_blacklist'
  >,
) {
  allowlistText.value = settings.allowlist_channels.join('\n');
  adminAllowlistText.value = (settings.admin_allowlist_channels ?? []).join('\n');
  blacklistText.value = (settings.blacklist_channels ?? []).join('\n');
  leaderboardBlacklistText.value = (settings.leaderboard_blacklist ?? []).join('\n');
}

function parseChannelListText(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

const baseline = ref('');
let savedSettings: ChatbotSettings | undefined;
const snapshot = computed(() => JSON.stringify([form.value, allowlistText.value, adminAllowlistText.value, blacklistText.value, leaderboardBlacklistText.value]));
const dirty = computed(() => Boolean(baseline.value) && snapshot.value !== baseline.value);

function applySettings(settings: ChatbotSettings) {
  savedSettings = settings;
  form.value = structuredClone(settings);
  form.value.command_aliases ??= {};
  form.value.command_templates ??= {};
  syncChannelLists(settings);
  baseline.value = snapshot.value;
}

function discardChanges() {
  if (!window.confirm('Alle ungespeicherten Chatbot-Änderungen verwerfen?')) return;
  if (savedSettings) applySettings(savedSettings);
}

async function refreshAll(updateForm = false) {
  try {
    const [st, lb, lg] = await Promise.all([
      api.chatbot.status(),
      api.chatbot.leaderboard(50, searchQuery.value),
      api.chatbot.logs(40),
    ]);
    status.value = st;
    leaderboard.value = lb.items;
    logs.value = lg.items;
    if (updateForm || !form.value) {
      applySettings(st.settings);
    }
    errorText.value = '';
  } catch (err) {
    errorText.value = errorMessage(err);
  } finally {
    loading.value = false;
  }
}

function cleanAliases(raw: ChatbotCommandAliases): ChatbotCommandAliases {
  const out: ChatbotCommandAliases = {};
  for (const def of CHATBOT_BUILT_IN_COMMANDS) {
    const val = raw[def.id]?.trim().toLowerCase() ?? '';
    if (val && val !== def.defaultName) {
      out[def.id] = val;
    }
  }
  return out;
}

function resetCommandAliases() {
  if (!form.value) return;
  form.value.command_aliases = {};
}

const decidingWish = ref(false);
async function resolveWish(id: string, decision: 'accept' | 'reject') {
  if (!status.value || decidingWish.value) return;
  decidingWish.value = true;
  try {
    const result = await api.chatbot.resolveWish(id, decision);
    status.value.wishes = result.wishes;
    pushToast(decision === 'accept' ? 'Wunsch angenommen.' : 'Wunsch abgelehnt und Punkte erstattet.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    decidingWish.value = false;
    await refreshAll();
  }
}

async function startPoll() {
  try {
    await api.chatbot.startPoll();
    pushToast('Abstimmung gestartet.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
}

async function saveSettings() {
  if (!form.value) return;
  saving.value = true;
  try {
    const payload: ChatbotSettings = {
      ...form.value,
      command_aliases: cleanAliases(form.value.command_aliases ?? {}),
      command_templates: cleanChatbotMessageTemplates(form.value.command_templates) as ChatbotMessageTemplates,
      allowlist_channels: parseChannelListText(allowlistText.value),
      admin_allowlist_channels: parseChannelListText(adminAllowlistText.value),
      blacklist_channels: parseChannelListText(blacklistText.value),
      leaderboard_blacklist: leaderboardBlacklistText.value.split('\n').map((entry) => entry.trim()).filter(Boolean),
    };
    const res = await api.chatbot.saveSettings(payload);
    applySettings(res.settings);
    status.value = res.status;
    pushToast('Chatbot-Einstellungen gespeichert.', 'success');
    await refreshAll(false);
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    saving.value = false;
  }
}

async function connectNightbot() {
  if (!form.value || nightbotBusy.value) return;
  nightbotBusy.value = true;
  try {
    const payload: ChatbotSettings = {
      ...form.value,
      allowlist_channels: parseChannelListText(allowlistText.value),
      admin_allowlist_channels: parseChannelListText(adminAllowlistText.value),
      blacklist_channels: parseChannelListText(blacklistText.value),
      leaderboard_blacklist: leaderboardBlacklistText.value.split('\n').map((entry) => entry.trim()).filter(Boolean),
    };
    const saved = await api.chatbot.saveSettings(payload);
    applySettings(saved.settings);
    status.value = saved.status;
    const { url } = await api.chatbot.nightbotOAuthStart();
    window.location.assign(url);
  } catch (err) {
    pushToast(errorMessage(err), 'error');
    nightbotBusy.value = false;
  }
}

async function saveManualNightbotToken() {
  const token = manualNightbotToken.value.trim();
  if (!token || nightbotBusy.value) return;
  nightbotBusy.value = true;
  try {
    const res = await api.chatbot.nightbotSetToken(token);
    manualNightbotToken.value = '';
    if (status.value) status.value = res.status;
    pushToast('Nightbot-Token gespeichert und verifiziert.', 'success');
    await refreshAll(false);
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    nightbotBusy.value = false;
  }
}

async function disconnectNightbot() {
  if (nightbotBusy.value) return;
  nightbotBusy.value = true;
  try {
    const res = await api.chatbot.nightbotDisconnect();
    if (status.value) status.value = res.status;
    pushToast('Nightbot-Verbindung getrennt.', 'info');
    await refreshAll(false);
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    nightbotBusy.value = false;
  }
}

async function testNightbotMessage() {
  if (nightbotBusy.value) return;
  nightbotBusy.value = true;
  try {
    await api.chatbot.nightbotTest();
    pushToast('Testnachricht über Nightbot gesendet.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    nightbotBusy.value = false;
  }
}

async function startBot() {
  acting.value = true;
  try {
    status.value = await api.chatbot.start(manualVideoId.value.trim() || undefined);
    pushToast('Chatbot gestartet.', 'success');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    acting.value = false;
  }
}

async function stopBot() {
  acting.value = true;
  try {
    status.value = await api.chatbot.stop();
    pushToast('Chatbot gestoppt.', 'info');
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    acting.value = false;
  }
}

async function triggerTestToast() {
  try {
    await api.chatbot.testToast();
    testPreviewUrl.value = `/api/overlays/preview.png?chatbot_test=1&t=${Date.now()}`;
    await refreshAll();
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  }
}

function clearPointsHistory() {
  historyController?.abort();
  pointsHistory.value = null;
}

async function loadPointsHistory() {
  clearPointsHistory();
  const controller = new AbortController();
  historyController = controller;
  try {
    const { items } = await api.chatbot.pointHistory(pointsChannelId.value.trim(), controller.signal);
    if (!controller.signal.aborted) pointsHistory.value = items;
  } catch (error) {
    if (!controller.signal.aborted) pushToast(errorMessage(error), 'error');
  }
}

function selectPointsUser(user: ChatbotUserRecord) {
  pointsChannelId.value = user.channel_id;
  pointsDisplayName.value = '';
  pointsAmountInput.value?.focus();
  void loadPointsHistory();
}

async function savePoints() {
  const amount = pointsAmount.value;
  if (savingPoints.value || !canSavePoints.value || typeof amount !== 'number') return;
  savingPoints.value = true;
  try {
    const { user } = await api.chatbot.adjustUser(pointsChannelId.value.trim(), {
      display_name: pointsDisplayName.value.trim() || undefined,
      ...(pointsAction.value === 'set'
        ? { points: amount }
        : { delta: pointsAction.value === 'add' ? amount : -amount }),
    });
    pointsAmount.value = '';
    void loadPointsHistory();
    pushToast(`${user.display_name} hat jetzt ${formatChatbotPoints(user.points)} ${status.value?.currency_name ?? 'Punkte'}.`, 'success');
    await refreshAll();
  } catch (err) {
    pushToast(errorMessage(err), 'error');
  } finally {
    savingPoints.value = false;
  }
}

function directionLabel(dir: ChatbotLogEntry['direction']): string {
  switch (dir) {
    case 'overlay':
      return 'OVERLAY';
    case 'out':
      return 'CHAT';
    case 'dry_run':
      return 'DRY-RUN';
    default:
      return 'VERWORFEN';
  }
}

function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString('de-DE', { hour12: false });
}

onMounted(async () => {
  await refreshAll(true);
  if (route.query.nightbot === 'connected') {
    pushToast('Nightbot erfolgreich verbunden.', 'success');
    void router.replace({ query: { ...route.query, nightbot: undefined } });
  } else if (typeof route.query.nightbot_error === 'string' && route.query.nightbot_error) {
    pushToast(`Nightbot-Anmeldung fehlgeschlagen: ${route.query.nightbot_error}`, 'error');
    void router.replace({ query: { ...route.query, nightbot_error: undefined } });
  }
  pollTimer = setInterval(() => {
    if (document.hidden) return;
    void refreshAll(false);
  }, 4000);
});

onBeforeUnmount(() => {
  if (pollTimer) clearInterval(pollTimer);
  historyController?.abort();
});
</script>

<template>
  <section class="chatbot-view" :inert="saving" :aria-busy="saving">
    <header class="view-head">
      <div>
        <h1>YouTube-Chatbot</h1>
      </div>
      <div class="head-actions">
        <span class="pill" :class="readerClass">{{ readerLabel }}</span>
        <span class="pill accent">{{ modeBadge }}</span>
      </div>
    </header>

    <div v-if="errorText" class="card err-banner">{{ errorText }}</div>

    <div v-if="loading && !form" class="card muted">Lade Chatbot-Status…</div>

    <template v-else-if="form && status">
      <nav class="section-nav" aria-label="Chatbot-Bereiche">
        <button v-for="(label, key) in sections" :key="key" type="button"
          :aria-pressed="section === key" @click="section = key">
          {{ label }}
          <span v-if="key === 'output' && customTemplateCount > 0" aria-hidden="true">{{ customTemplateCount }}</span>
          <span v-if="key === 'wishes'" aria-hidden="true">{{ status.wishes.length }}</span>
          <span v-if="key === 'shop'" aria-hidden="true">{{ form.community.shop.length }}</span>
        </button>
      </nav>

      <div v-show="section === 'overview'" class="grid-2">
        <article class="card">
          <h2>Steuerung</h2>
          <div class="kv-grid">
            <div>
              <span class="kv-label">Aktive Video-ID</span>
              <strong>{{ status.video_id || '—' }}</strong>
            </div>
            <div>
              <span class="kv-label">Nachrichten gelesen</span>
              <strong>{{ status.messages_read }}</strong>
            </div>
            <div>
              <span class="kv-label">Commands verarbeitet</span>
              <strong>{{ status.commands_handled }}</strong>
            </div>
            <div>
              <span class="kv-label">Overlay-Ausgaben</span>
              <strong>{{ status.overlay_toasts_sent }}</strong>
            </div>
            <div>
              <span class="kv-label">Heist-Status</span>
              <strong>
                {{
                  status.heist.phase === 'recruiting'
                    ? `Läuft (${status.heist.participants} / ${formatChatbotPoints(status.heist.totalPool)} ${status.currency_name})`
                    : status.heist.phase === 'cooldown'
                      ? 'Cooldown'
                      : 'Bereit'
                }}
              </strong>
            </div>
            <div>
              <span class="kv-label">Zuschauer im Store</span>
              <strong>{{ status.users_count }}</strong>
            </div>
          </div>

          <div class="row-actions">
            <input
              v-model="manualVideoId"
              class="hw-input"
              placeholder="Video-ID für Test (leer = aktiver Broadcast)"
            />
            <button
              class="hw-btn primary"
              :disabled="acting"
              @click="startBot"
            >
              Starten
            </button>
            <button
              class="hw-btn"
              :disabled="acting || status.reader_state === 'stopped'"
              @click="stopBot"
            >
              Stoppen
            </button>
            <button class="hw-btn" @click="triggerTestToast">
              Test im Overlay
            </button>
          </div>
          <img
            v-if="testPreviewUrl"
            :src="testPreviewUrl"
            alt="Vorschau der Chatbot-Testnachricht im Overlay"
            class="chatbot-test-preview"
          />
        </article>

        <article class="card">
          <h2>YouTube-API-Quota</h2>
          <p class="muted small">
            Im Modus <strong>Overlay</strong> werden 0 Units verbraucht. Erst in <em>Chat</em> oder
            <em>Overlay + Chat</em> kostet jede gesendete Antwort 20 Units.
          </p>
          <div class="kv-grid">
            <div>
              <span class="kv-label">Chatbot heute</span>
              <strong>{{ status.sender.quota_used_today }} / {{ status.sender.daily_quota_budget }} Units</strong>
            </div>
            <div>
              <span class="kv-label">Gesamt-Projekt</span>
              <strong>{{ status.youtube_quota.used_today }} / {{ status.youtube_quota.daily_quota_limit }} Units</strong>
            </div>
            <div>
              <span class="kv-label">Gesendet / Verworfen</span>
              <strong>{{ status.sender.sent_today }} / {{ status.sender.dropped_budget + status.sender.dropped_queue }}</strong>
            </div>
            <div>
              <span class="kv-label">Queue / Overlay-Ausweich</span>
              <strong>{{ status.sender.queue_depth }} / {{ status.overflowed_to_overlay }}</strong>
            </div>
            <div>
              <span class="kv-label">Dry-Run-Antworten</span>
              <strong>{{ status.sender.dry_run_count }}</strong>
            </div>
          </div>
          <div class="meter">
            <div class="meter-fill" :style="{ width: `${quotaPercent}%` }" />
          </div>
        </article>
      </div>

      <div v-show="section === 'settings'" class="grid-2">
        <article class="card">
          <h2>Grundeinstellungen</h2>
          <div class="form-grid">
            <label class="toggle-row">
              <input v-model="form.enabled" type="checkbox" />
              <span>Chatbot aktiviert</span>
            </label>
            <label class="toggle-row">
              <input v-model="form.dry_run" type="checkbox" />
              <span>Dry-Run (Chat-Antworten nur protokollieren)</span>
            </label>

            <label>
              <span>Ausgabemodus</span>
              <select v-model="form.output_mode" class="hw-input">
                <option value="overlay">Overlay-Chatfenster (0 Units · Standard)</option>
                <option value="both">Overlay + YouTube-Chat</option>
                <option value="chat">Nur YouTube-Chat</option>
              </select>
            </label>

            <label>
              <span>Chat-Versand über</span>
              <select v-model="form.chat_provider" class="hw-input">
                <option value="youtube_api">YouTube Data API (20 Units/Msg)</option>
                <option value="nightbot">Nightbot API (0 YouTube-Units · ≥ 5 s Takt)</option>
              </select>
            </label>

            <label>
              <span>Währungsname</span>
              <input v-model="form.currency_name" class="hw-input" maxlength="32" />
            </label>

            <label>
              <span>Command-Prefix</span>
              <input v-model="form.command_prefix" class="hw-input" maxlength="4" />
            </label>

            <label>
              <span>Broadcast-/Video-ID (optional)</span>
              <input v-model="form.broadcast_id" class="hw-input" placeholder="Leer = aktiver RELAY-Broadcast" />
            </label>

            <label>
              <span>Antworten im Overlay (Sekunden, 0 = dauerhaft)</span>
              <input v-model.number="form.overlay_duration_seconds" type="number" min="0" max="30" class="hw-input" />
            </label>

            <label>
              <span>Chatbot-Tagesbudget (Units)</span>
              <input v-model.number="form.daily_quota_budget" type="number" min="0" max="100000" step="100" class="hw-input" />
            </label>

            <label>
              <span>Queue → Overlay ab (0 = aus)</span>
              <input
                v-model.number="form.chat_queue_overflow_threshold"
                type="number"
                min="0"
                max="50"
                class="hw-input"
                title="Leitet Info-/Spielantworten automatisch ins Overlay um, sobald so viele Nachrichten in der Chat-Queue warten"
              />
            </label>
          </div>
        </article>

        <article class="card">
          <h2>Test-Allow-List</h2>
          <label class="toggle-row">
            <input v-model="form.allowlist_enabled" type="checkbox" />
            <span>Nur erlaubte Kanäle / Tester zulassen</span>
          </label>
          <p class="muted small">
            Nutze zum Testen deine YouTube-Kanal-ID (<code>UC…</code>). Namen werden mit dem
            Anzeigenamen aus dem Chat abgeglichen. Bei aktiver, leerer Liste beantwortet der Bot
            keine Befehle.
          </p>
          <textarea
            v-model="allowlistText"
            class="hw-input textarea"
            rows="6"
            placeholder="Ein Eintrag pro Zeile, z. B.:&#10;UCxxxxxxxxxxxxxxxxxxxxxx&#10;Dein Anzeigename"
          />
        </article>

        <article class="card">
          <h2>Admin-Allow-List</h2>
          <label class="toggle-row">
            <input v-model="form.admin_allowlist_enabled" type="checkbox" />
            <span>Admin-Befehle auf Kanalinhaber &amp; Liste beschränken</span>
          </label>
          <p class="muted small">
            Steuert <code>{{ cmdLabel('addpoints') }}</code>, <code>{{ cmdLabel('setpoints') }}</code>,
            <code>{{ cmdLabel('schaetzenstart') }}</code>, <code>{{ cmdLabel('verlosungstart') }}</code>,
            <code>{{ cmdLabel('rundeabbruch') }}</code>, <code>{{ cmdLabel('zielstart') }}</code> und
            <code>{{ cmdLabel('zielabbruch') }}</code>. Wenn aktiv, dürfen nur Kanalinhaber und
            hier eingetragene Kanäle (möglichst <code>UC…</code>) diese Befehle nutzen – sonstige
            YouTube-Moderatoren nicht. Wenn aus, dürfen Kanalinhaber, alle Moderatoren sowie
            eingetragene Kanäle Admin-Befehle ausführen.
          </p>
          <textarea
            v-model="adminAllowlistText"
            class="hw-input textarea"
            rows="6"
            placeholder="Ein Eintrag pro Zeile, z. B.:&#10;UCxxxxxxxxxxxxxxxxxxxxxx&#10;@CoAdmin"
          />
        </article>

        <article class="card">
          <h2>Bot-Blacklist</h2>
          <p class="muted small">
            Hier eingetragene Bot- oder Zweitkonten (YouTube-Kanal-ID <code>UC…</code>,
            <code>@Handle</code> oder Anzeigename) erhalten keine Chat-Punkte, erscheinen nicht in
            der Overlay-Rangliste und lösen keine Befehle aus.
          </p>
          <textarea
            v-model="blacklistText"
            class="hw-input textarea"
            rows="6"
            placeholder="Ein Eintrag pro Zeile, z. B.:&#10;Nightbot&#10;UCxxxxxxxxxxxxxxxxxxxxxx&#10;Mein Bot-Konto"
          />
        </article>
      </div>

      <article v-show="section === 'settings'" class="card">
        <h2>Ranglisten-Blacklist</h2>
        <p id="leaderboard-blacklist-help" class="muted small">
          Ein Anzeigename, @Handle oder eine YouTube-Kanal-ID pro Zeile.
          Ausgeschlossene Konten sammeln weiter Punkte und können sie einlösen.
        </p>
        <textarea
          v-model="leaderboardBlacklistText"
          class="hw-input textarea"
          rows="4"
          aria-label="Ranglisten-Blacklist"
          aria-describedby="leaderboard-blacklist-help"
        />
      </article>

      <article v-show="section === 'settings'" class="card">
        <div class="card-head-row">
          <h2>Nightbot-Anbindung (0 YouTube-API-Units)</h2>
          <span class="pill" :class="nightbotStatusClass">{{ nightbotStatusLabel }}</span>
        </div>
        <p class="muted small">
          Sendet Chat-Antworten über <code>api.nightbot.tv/1/channel/send</code> (max. 1 Nachricht alle 5 s).
          Callback-URL für die Nightbot-App: <code>{{ nightbotCallbackUrl }}</code>
        </p>
        <div class="form-grid">
          <label>
            <span>Nightbot Client-ID</span>
            <input v-model.trim="form.nightbot.client_id" class="hw-input" placeholder="Nightbot OAuth Client-ID" />
          </label>
          <label>
            <span>Nightbot Client-Secret</span>
            <input
              v-model.trim="form.nightbot.client_secret"
              type="password"
              class="hw-input"
              autocomplete="new-password"
              :placeholder="form.nightbot.client_secret_set ? '•••••••• (gesetzt – leer lassen zum Behalten)' : 'Client-Secret eingeben'"
            />
          </label>
          <label>
            <span>Redirect-URI (optional)</span>
            <input v-model.trim="form.nightbot.redirect_uri" class="hw-input" :placeholder="nightbotCallbackUrl" />
          </label>
          <label>
            <span>YouTube Chat-ID (optional)</span>
            <input v-model.trim="form.nightbot.chat_id" class="hw-input" placeholder="Nur bei mehreren aktiven YouTube-Chats" />
          </label>
        </div>
        <div class="row-actions" style="margin-top: 10px">
          <button
            type="button"
            class="hw-btn primary"
            :disabled="nightbotBusy || !form.nightbot.client_id.trim() || (!form.nightbot.client_secret?.trim() && !form.nightbot.client_secret_set)"
            @click="connectNightbot"
          >
            {{ status.nightbot.connected ? 'Nightbot neu verbinden' : 'Speichern & mit Nightbot verbinden' }}
          </button>
          <button
            type="button"
            class="hw-btn"
            :disabled="nightbotBusy || !status.nightbot.connected"
            @click="testNightbotMessage"
          >
            Testnachricht senden
          </button>
          <button
            type="button"
            class="hw-btn"
            :disabled="nightbotBusy || !status.nightbot.connected"
            @click="disconnectNightbot"
          >
            Trennen
          </button>
        </div>
        <details style="margin-top: 10px">
          <summary class="muted small">Alternativ: Access-Token direkt speichern</summary>
          <div class="row-actions" style="margin-top: 8px">
            <input
              v-model.trim="manualNightbotToken"
              type="password"
              class="hw-input"
              placeholder="Nightbot Bearer Access-Token (Scope: channel_send)"
            />
            <button
              type="button"
              class="hw-btn"
              :disabled="nightbotBusy || !manualNightbotToken.trim()"
              @click="saveManualNightbotToken"
            >
              Token speichern
            </button>
          </div>
        </details>
      </article>

      <article v-show="section === 'games'" class="card">
        <h2>Punkte &amp; Spiele</h2>
        <div class="form-grid cols-4">
          <label>
            <span>Punkte / Intervall</span>
            <input v-model.number="form.points_per_interval" type="number" min="0" :max="MAX_CHATBOT_POINTS_PER_INTERVAL" class="hw-input" />
          </label>
          <label>
            <span>Intervall (Min.)</span>
            <input v-model.number="form.interval_minutes" type="number" min="1" class="hw-input" />
          </label>
          <label>
            <span>User-Cooldown (s)</span>
            <input v-model.number="form.user_cooldown_seconds" type="number" min="0" class="hw-input" />
          </label>
          <label>
            <span>Member-Multiplikator</span>
            <input v-model.number="form.subscriber_multiplier" type="number" min="1" max="10" step="0.1" class="hw-input" />
          </label>
        </div>

        <details class="alias-panel" open>
          <summary>Einsatzlimits</summary>
          <div class="games-grid">
            <div v-for="game in (['gamble', 'slots', 'heist'] as const)" :key="game" class="game-box">
              <strong>{{ cmdLabel(game) }}</strong>
              <div class="form-grid">
                <label>Minimum<input v-model.number="form[game].min_bet" type="number" min="1" :max="MAX_CHATBOT_BET" class="hw-input" /></label>
                <label>Maximum<input v-model.number="form[game].max_bet" type="number" min="1" :max="MAX_CHATBOT_BET" class="hw-input" /></label>
              </div>
            </div>
            <div class="game-box">
              <strong>Bosskampf und PK-Wetten</strong>
              <div class="form-grid">
                <label>Bosskampf-Maximum<input v-model.number="form.minigames.raid_max" type="number" min="1" :max="MAX_CHATBOT_BET" class="hw-input" /></label>
                <label>PK-Maximum<input v-model.number="form.restream.max_bet" type="number" min="1" :max="MAX_CHATBOT_BET" class="hw-input" /></label>
              </div>
            </div>
            <div class="game-box">
              <strong>Langzeitwetten</strong>
              <div class="form-grid">
                <label>Standard-Minimum<input v-model.number="form.longbets.min" type="number" min="1" :max="MAX_CHATBOT_BET" class="hw-input" /></label>
                <label>Standard-Maximum<input v-model.number="form.longbets.max" type="number" min="1" :max="MAX_CHATBOT_BET" class="hw-input" /></label>
              </div>
            </div>
          </div>
        </details>

        <div class="games-grid">
          <div class="game-box">
            <label class="toggle-row">
              <input v-model="form.gamble.enabled" type="checkbox" />
              <strong>{{ cmdLabel('gamble') }}</strong>
            </label>
            <div class="form-grid">
              <label><span>Gewinnchance %</span><input v-model.number="form.gamble.win_chance_percent" type="number" min="1" max="100" class="hw-input" /></label>
              <label><span>Jackpot %</span><input v-model.number="form.gamble.jackpot_chance_percent" type="number" min="0" max="50" class="hw-input" /></label>
            </div>
          </div>

          <div class="game-box">
            <label class="toggle-row">
              <input v-model="form.slots.enabled" type="checkbox" />
              <strong>{{ cmdLabel('slots') }}</strong>
            </label>
            <div class="form-grid">
              <label><span>2 Gleiche ×</span><input v-model.number="form.slots.two_of_kind_multiplier" type="number" min="1" step="0.1" class="hw-input" /></label>
              <label><span>Jackpot ×</span><input v-model.number="form.slots.jackpot_multiplier" type="number" min="1" step="0.5" class="hw-input" /></label>
            </div>
          </div>

          <div class="game-box">
            <label class="toggle-row">
              <input v-model="form.heist.enabled" type="checkbox" />
              <strong>{{ cmdLabel('heist') }}</strong>
            </label>
            <div class="form-grid">
              <label><span>Beitritt (s)</span><input v-model.number="form.heist.join_seconds" type="number" min="5" max="300" class="hw-input" /></label>
              <label><span>Cooldown (s)</span><input v-model.number="form.heist.cooldown_seconds" type="number" min="0" max="3600" class="hw-input" /></label>
            </div>
          </div>
        </div>


        <details class="alias-panel">
          <summary>Bosskampf</summary>
          <div class="form-grid cols-4 restream">
            <label class="toggle-row"><input v-model="form.minigames.raid" type="checkbox" /> {{ cmdLabel('raid') }}</label>
            <label>Boss-HP<input class="hw-input" v-model.number="form.minigames.raid_hp" type="number" min="2" :max="MAX_CHATBOT_BET" /></label>
            <label>Dauer (s)<input class="hw-input" v-model.number="form.minigames.raid_seconds" type="number" min="15" max="300" /></label>
          </div>
          <p class="muted small">Start und Teilnahme mit {{ cmdLabel('raid') }} und Einsatz, z. B. {{ cmdLabel('raid') }} {{ Math.min(10, form.minigames.raid_max) }}. Pro Person ein Angriff. Jeder Punkt kostet den Boss 1 HP. Bei Sieg erhalten alle den doppelten Einsatz, bei Zeitablauf verlieren sie ihn.</p>
        </details>

        <details class="alias-panel">
          <summary>Tagesbonus und Serie</summary>
          <div class="form-grid cols-4 restream">
            <label class="toggle-row"><input v-model="form.minigames.daily" type="checkbox" /> {{ cmdLabel('daily') }}</label>
            <label class="toggle-row"><input v-model="form.minigames.streak" type="checkbox" /> {{ cmdLabel('streak') }}</label>
            <label>Tagesbonus<input class="hw-input" v-model.number="form.minigames.daily_points" type="number" min="1" max="100000" /></label>
            <label>Bonus je Folgetag<input class="hw-input" v-model.number="form.minigames.streak_bonus" type="number" min="0" max="10000" /></label>
          </div>
          <p class="muted small">Einmal täglich ab Mitternacht in Berlin. Der Bonus steigt bis Tag 7. Die Serie zählt aufeinanderfolgende Abholungen.</p>
        </details>

        <details class="alias-panel">
          <summary>Live-Abstimmung</summary>
          <div class="form-grid cols-4 restream">
            <label class="toggle-row"><input v-model="form.minigames.vote" type="checkbox" /> {{ cmdLabel('vote') }}</label>
            <label>Dauer (s)<input class="hw-input" v-model.number="form.minigames.vote_seconds" type="number" min="15" max="600" /></label>
          </div>
          <div class="form-grid cols-4 restream">
            <label>Frage<input class="hw-input" v-model="form.minigames.question" maxlength="50" /></label>
            <label v-for="(_, i) in form.minigames.choices" :key="i">Antwort {{ i + 1 }}
              <input class="hw-input" v-model="form.minigames.choices[i]" maxlength="20" />
            </label>
          </div>
          <button type="button" class="hw-btn sm" :disabled="dirty || !form.minigames.vote || status?.reader_state !== 'connected'" @click="startPoll">Abstimmung starten</button>
          <span v-if="dirty" class="muted small"> Vor dem Start Änderungen speichern.</span>
          <p class="muted small">Eine Stimme pro Person mit {{ cmdLabel('vote') }} 1, 2 oder 3. Das Ergebnis dient der Regie als Empfehlung.</p>
        </details>

        <details class="alias-panel">
          <summary>Buchstabensalat</summary>
          <div class="form-grid cols-4 restream">
            <label class="toggle-row"><input v-model="form.minigames.wort" type="checkbox" /> {{ cmdLabel('wort') }}</label>
            <label>Intervall (Min.)<input class="hw-input" v-model.number="form.minigames.word_minutes" type="number" min="1" max="1440" /></label>
            <label>Dauer (s)<input class="hw-input" v-model.number="form.minigames.word_seconds" type="number" min="10" max="120" /></label>
            <label>Gewinn<input class="hw-input" v-model.number="form.minigames.word_points" type="number" min="1" max="100000" /></label>
          </div>
          <label>Wörter (mit Komma trennen)<textarea class="hw-input" v-model="form.minigames.words" maxlength="2000" /></label>
          <p class="muted small">Bei verbundenem Chat startet nach jedem Intervall ein Rätsel. Die erste richtige Antwort mit {{ cmdLabel('wort') }} Lösung gewinnt.</p>
        </details>

        <details class="alias-panel">
          <summary>Restream &amp; TikTok</summary>
          <div class="form-grid cols-4 restream">
            <label class="toggle-row" v-for="id in (['streamer','uptime','zuschauer','queue','next','wette','claim'] as const)" :key="id">
              <input v-model="form.restream[id]" type="checkbox" /> {{ cmdLabel(id) }}
            </label>
            <label class="toggle-row"><input v-model="form.restream.announce" type="checkbox" /> Quellenwechsel ansagen</label>
            <label>PK-Annahmeschwelle (Min, 0 = aus)<input class="hw-input" v-model.number="form.restream.bet_cutoff_minutes" type="number" min="0" max="60" step="0.5" /></label>
            <label>Geschenk ab (TikTok-Coins)<input class="hw-input" v-model.number="form.restream.gift_coins" type="number" min="1" max="1000000" /></label>
            <label>Teilnahme (Sekunden)<input class="hw-input" v-model.number="form.restream.claim_seconds" type="number" min="10" max="300" /></label>
            <label>Punkte pro Person<input class="hw-input" v-model.number="form.restream.claim_points" type="number" min="1" max="100000" /></label>
          </div>
          <p class="muted small">{{ cmdLabel('wette') }} 1 50 setzt 50 Punkte auf den Streamer, 2–4 auf einen Gegner. Ein Tipp pro Match mit Match-ID (1:1, 2:2, 3er oder 4er) im TikTok-Webcast; mit Annahmeschwelle nur bis zur eingestellten Match-Minute. Gewinner erhalten den doppelten Einsatz. Bei Abbruch, Gleichstand oder unklarem Ergebnis wird der Einsatz erstattet.</p>
          <p class="muted small">Große Geschenke im Orion-Geschenkfeed öffnen den Coin-Regen. Mit {{ cmdLabel('claim') }} einmal pro Person teilnehmen.</p>
        </details>

        <ChatbotSilvesterCard
          v-if="form.silvester"
          v-model="form.silvester"
          :prefix="form.command_prefix"
          :aliases="form.command_aliases"
          :currency="form.currency_name"
          :connected="status.enabled && status.reader_state === 'connected'"
          :dirty="dirty"
          :status="status.silvester"
          @changed="refreshAll()"
        />
      </article>

      <article v-show="section === 'commands'" class="card">
        <h2>Chat-Befehle</h2>
        <div class="games-grid">
          <div class="game-box">
            <label class="toggle-row"><input type="checkbox" v-model="form.viewer.sfx" /><strong>{{ cmdLabel('sfx') }} · Shop-Sounds</strong></label>
            <label>Sounds pro Seite<input class="hw-input" type="number" min="1" max="5" v-model.number="form.viewer.sfx_page_size" /></label>
            <p class="muted small">Listet verfügbare Sounds mit Preis und Kürzel für {{ cmdLabel('einloesen') }}.</p>
          </div>
          <div class="game-box">
            <label class="toggle-row"><input type="checkbox" v-model="form.viewer.song" /><strong>{{ cmdLabel('song') }} · Soundboard-Titel</strong></label>
            <label class="toggle-row"><input type="checkbox" v-model="form.viewer.song_time" /> Position und Dauer anzeigen</label>
          </div>
          <div class="game-box">
            <label class="toggle-row"><input type="checkbox" v-model="form.viewer.help" /><strong>{{ cmdLabel('help') }} · Zuschauerhilfe</strong></label>
            <label class="toggle-row"><input type="checkbox" v-model="form.viewer.help_custom" /> Eigene Befehle auflisten</label>
            <p class="muted small">Weitere Seiten mit {{ cmdLabel('help') }} 2 abrufen.</p>
          </div>
        </div>
        <details class="alias-panel">
          <summary>Standardbefehle umbenennen</summary>
          <div class="alias-head">
            <p class="muted small">
              Leeres Feld = Standardname (inkl. bisheriger Standard-Aliase). Eingetragene Namen ersetzen den Standardbefehl.
            </p>
            <button type="button" class="hw-btn sm" @click="resetCommandAliases">
              Alle zurücksetzen
            </button>
          </div>
          <div class="form-grid cols-4">
            <label v-for="def in CHATBOT_BUILT_IN_COMMANDS" :key="def.id">
              <span>{{ def.label }}</span>
              <div class="prefix-input">
                <span class="prefix-tag">{{ form.command_prefix }}</span>
                <input
                  v-model.trim="form.command_aliases[def.id]"
                  class="hw-input"
                  maxlength="24"
                  :placeholder="def.defaultName"
                />
              </div>
            </label>
          </div>
        </details>
      </article>

      <article v-show="section === 'games' || section === 'commands'" class="card">
        <ChatbotCommunityCard
          :show-commands="section === 'commands'"
          v-model="form.community"
          :prefix="form.command_prefix"
          :aliases="form.command_aliases"
          :connected="status.enabled && status.reader_state === 'connected'"
          :status="status.community"
          @quiz-started="refreshAll()"
        />
      </article>

      <ChatbotCommandTemplates
        v-show="section === 'output'"
        v-model="form.command_templates"
        :currency="form.currency_name"
        :prefix="form.command_prefix"
        :aliases="form.command_aliases"
        :command="cmdLabel"
      />

      <ChatbotLongBets v-show="section === 'longbets'" v-model="form.longbets"
        :bets="status.longbets" :currency="form.currency_name" :command="cmdLabel"
        @changed="refreshAll()" />

      <article v-show="section === 'wishes'" class="card">
        <h2>Streamer-Wünsche</h2>
        <div class="form-grid">
          <label class="toggle-row"><input type="checkbox" v-model="form.viewer.wunsch" /><strong>{{ cmdLabel('wunsch') }} @TikTokName</strong></label>
          <label>Preis in {{ form.currency_name }}<input class="hw-input" type="number" min="1" max="1000000" v-model.number="form.viewer.wish_price" /></label>
        </div>
        <p class="muted small">Pro Zuschauer und TikTok-Name ist je ein Wunsch offen. Annehmen schließt den Wunsch ohne Quellenwechsel ab. Ablehnen erstattet den bezahlten Preis.</p>
        <p v-if="!status.wishes.length" class="muted small">Keine offenen Wünsche.</p>
        <div v-else class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Eingang</th><th>TikTok</th><th>Von</th><th>{{ status.currency_name }}</th><th>Entscheidung</th></tr></thead>
            <tbody>
              <tr v-for="wish in status.wishes" :key="wish.id">
                <td>{{ new Date(wish.createdAt).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) }}</td>
                <td><a :href="`https://www.tiktok.com/@${encodeURIComponent(wish.handle)}/live`" target="_blank" rel="noopener noreferrer">@{{ wish.handle }}</a></td>
                <td>{{ wish.displayName }}</td>
                <td>{{ formatChatbotPoints(wish.amount) }}</td>
                <td><div class="row-actions">
                  <button type="button" class="hw-btn sm" :disabled="decidingWish" @click="resolveWish(wish.id, 'accept')">Annehmen</button>
                  <button type="button" class="hw-btn sm" :disabled="decidingWish" @click="resolveWish(wish.id, 'reject')">Ablehnen &amp; erstatten</button>
                </div></td>
              </tr>
            </tbody>
          </table>
        </div>
      </article>

      <article v-show="section === 'shop'" class="card">
        <ChatbotShop v-model="form.community" :currency="form.currency_name"
          :shop-command="cmdLabel('shop')" :redeem-command="cmdLabel('einloesen')" />
      </article>

      <div v-show="section === 'points' || section === 'overview'">
        <article v-show="section === 'points'" class="card">
          <div class="card-head-row">
            <h2>Punkteverwaltung</h2>
            <input
              v-model="searchQuery"
              class="hw-input compact" aria-label="Zuschauer suchen"
              placeholder="Suchen…"
              @input="refreshAll(false)"
            />
          </div>
          <form class="points-form" @submit.prevent="savePoints">
            <fieldset class="form-grid" :disabled="savingPoints">
              <label>
                <span>YouTube-Kanal-ID</span>
                <input v-model.trim="pointsChannelId" class="hw-input" placeholder="UC…" maxlength="128" required @input="pointsDisplayName = ''; clearPointsHistory()" />
              </label>
              <label>
                <span>Anzeigename (optional)</span>
                <input v-model.trim="pointsDisplayName" class="hw-input" maxlength="128" />
              </label>
              <label>
                <span>Aktion</span>
                <select v-model="pointsAction" class="hw-input">
                  <option value="add">Hinzufügen</option>
                  <option value="remove">Abziehen</option>
                  <option value="set">Punktestand setzen</option>
                </select>
              </label>
              <label>
                <span>Anzahl {{ status.currency_name }}</span>
                <input
                  ref="pointsAmountInput"
                  v-model.number="pointsAmount"
                  class="hw-input"
                  type="number"
                  :min="minPointsAmount"
                  :max="MAX_CHATBOT_POINT_ADJUSTMENT"
                  step="1"
                  required
                />
              </label>
            </fieldset>
            <button type="submit" class="hw-btn primary" :disabled="savingPoints || !canSavePoints">
              {{ savingPoints ? 'Speichere…' : 'Punkte speichern' }}
            </button>
          </form>
          <p class="muted small">
            Berechtigte Kanäle können im Chat
            <code>{{ pointsCommand }} &lt;Kanal-ID oder Anzeigename&gt; &lt;Anzahl&gt;</code> verwenden.
            Zuschauer können mit <code>{{ giveCommand }} &lt;Name&gt; &lt;Anzahl&gt;</code> eigene Punkte verschenken.
          </p>
          <details v-if="pointsHistory" open>
            <summary>Punkteverlauf</summary>
            <p v-if="pointsHistory.length === 0" class="muted small">Noch keine Buchungen vorhanden.</p>
            <div v-else class="table-wrap"><table class="data-table">
              <thead><tr><th>Zeit</th><th>Grund</th><th class="num">Änderung</th><th class="num">Stand</th></tr></thead>
              <tbody>
                <tr v-for="(entry, index) in pointsHistory" :key="index">
                  <td>{{ new Date(entry.at_ms).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) }}</td>
                  <td>{{ pointReasons[entry.reason] ?? entry.reason }}</td>
                  <td class="num">{{ entry.delta > 0 ? '+' : '' }}{{ formatChatbotPoints(entry.delta) }}</td>
                  <td class="num">{{ formatChatbotPoints(entry.balance) }}</td>
                </tr>
              </tbody>
            </table></div>
          </details>
          <div v-if="leaderboard.length === 0" class="muted small">
            {{ searchQuery.trim() ? 'Keine Zuschauer gefunden.' : 'Noch keine Zuschauer erfasst.' }}
          </div>
          <div v-else class="table-wrap"><table class="data-table ranking">
            <thead>
              <tr>
                <th>#</th>
                <th>Zuschauer</th>
                <th class="num">{{ status.currency_name }}</th>
                <th class="num">W/L</th>
                <th class="num">Aktion</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(u, i) in leaderboard" :key="u.channel_id">
                <td>{{ i + 1 }}</td>
                <td>
                  <div>{{ u.display_name }}</div>
                  <div class="muted tiny">{{ u.channel_id }}</div>
                </td>
                <td class="num"><strong>{{ formatChatbotPoints(u.points) }}</strong><span class="mobile-label"> {{ status.currency_name }}</span></td>
                <td class="num">{{ u.wins }}/{{ u.losses }}<span class="mobile-label"> W/L</span></td>
                <td class="num">
                  <button type="button" class="hw-btn sm" :disabled="savingPoints" @click="selectPointsUser(u)">Auswählen</button>
                </td>
              </tr>
            </tbody>
          </table></div>
        </article>

        <article v-show="section === 'overview'" class="card">
          <h2>Letzte Aktivitäten</h2>
          <div v-if="logs.length === 0" class="muted small">Noch keine Bot-Ausgaben.</div>
          <ul v-else class="log-list">
            <li v-for="(entry, idx) in logs" :key="`${entry.at_ms}-${idx}`" class="log-item">
              <div class="log-meta">
                <span class="pill tiny-pill" :class="entry.direction === 'dropped' ? 'bad' : 'accent'">
                  {{ directionLabel(entry.direction) }}
                </span>
                <span class="muted tiny">{{ formatTime(entry.at_ms) }} · {{ entry.command }}</span>
              </div>
              <div class="log-text">{{ entry.text }}</div>
              <div v-if="entry.reason" class="tiny err-text">Grund: {{ entry.reason }}</div>
            </li>
          </ul>
        </article>
      </div>
      <div v-if="dirty" class="save-bar">
        <span role="status">Ungespeicherte Änderungen</span>
        <button class="hw-btn" :disabled="saving" @click="discardChanges">Verwerfen</button>
        <button class="hw-btn primary" :disabled="saving" @click="saveSettings">
          {{ saving ? 'Speichere…' : 'Speichern' }}
        </button>
      </div>
    </template>
  </section>
</template>

<style scoped>
.points-form {
  display: grid;
  gap: 10px;
  justify-items: start;
}
.points-form fieldset {
  align-self: stretch;
  justify-self: stretch;
  min-width: 0;
  border: 0;
  padding: 0;
  margin: 0;
}

.chatbot-test-preview {
  display: block;
  max-width: 100%;
  max-height: 360px;
  background: var(--surface-0, #111827);
}

.chatbot-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.view-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}

.view-head h1 {
  margin: 0 0 4px;
  font-size: 1.25rem;
}

.view-head p {
  margin: 0;
  max-width: 72ch;
}

.head-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.grid-2 {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr));
  gap: 14px;
}

.card {
  background: var(--surface, #141923);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.16));
  border-radius: var(--radius-card, 3px);
  padding: 14px 16px;
}

.card h2 {
  margin: 0 0 10px;
  font-size: 0.95rem;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

.card-head-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.card-head-row h2 {
  margin: 0;
}

.kv-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
  gap: 10px;
  margin-bottom: 12px;
}

.kv-label {
  display: block;
  font-size: 0.72rem;
  color: var(--text-muted, #94a3b8);
}

.row-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.row-actions .hw-input {
  flex: 1 1 220px;
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(190px, 100%), 1fr));
  gap: 10px;
}

.form-grid.cols-4 {
  grid-template-columns: repeat(auto-fit, minmax(min(150px, 100%), 1fr));
}

.form-grid label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 0.78rem;
}

.toggle-row {
  display: flex !important;
  flex-direction: row !important;
  align-items: center;
  gap: 8px;
  font-size: 0.85rem;
}

.games-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(270px, 100%), 1fr));
  gap: 12px;
  margin-top: 12px;
}

.game-box {
  background: var(--surface-2);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.14));
  border-radius: var(--radius-control, 3px);
  padding: 10px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.hw-input {
  background: var(--bg-soft);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  border-radius: var(--radius-control, 3px);
  color: var(--text, #f1f5f9);
  padding: 6px 8px;
  font-size: 0.85rem;
}

.hw-input.compact {
  max-width: 180px;
}

.textarea {
  width: 100%;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  resize: vertical;
}

.hw-btn {
  background: var(--surface-3);
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: var(--radius-control, 3px);
  color: var(--text);
  padding: 6px 12px;
  font-size: 0.82rem;
  cursor: pointer;
}

.hw-btn.primary {
  color: var(--on-accent);
  background: var(--accent-strong);
  border-color: var(--accent, #3b82f6);
}

.hw-btn.sm {
  padding: 3px 6px;
  font-size: 0.72rem;
  margin-left: 4px;
}

.hw-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.save-bar {
  display: flex;
  justify-content: flex-end;
  position: sticky;
  bottom: 8px;
  z-index: 3;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
  padding: 10px;
  background: var(--surface-2);
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-card);
}
.save-bar span { color: var(--accent-text); margin-right: auto; font-size: .82rem; }
.section-nav {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  padding: 4px;
  gap: 4px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
}
.section-nav button {
  background: transparent;
  color: var(--text-muted);
  font-size: .84rem;
  font-weight: 600;
  min-height: 42px;
  border: 1px solid transparent;
  border-radius: var(--radius-control);
  cursor: pointer;
}
.section-nav button:hover, .hw-btn:not(.primary):hover { background: var(--surface-hover); }
.section-nav button[aria-pressed=true] {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-text);
}
.section-nav span { font-variant-numeric: tabular-nums; margin-left: 4px; color: var(--text-muted); }
.chatbot-view { container-type: inline-size; min-width: 0; overflow-wrap: anywhere; }
.card, .form-grid label, .hw-input, .game-box, .row-actions > * { min-width: 0; max-width: 100%; }
.card-head-row { flex-wrap: wrap; }
.hw-input, .hw-btn { min-height: 36px; }
.kv-grid > div { background: var(--bg-soft); padding: 10px; border-radius: var(--radius-control); }
.kv-grid strong { font-size: 1rem; font-variant-numeric: tabular-nums; }
.kv-label { margin-bottom: 5px; }
.restream { margin-top: 12px; }
.table-wrap { overflow-x: auto; }
.data-table td:nth-child(2) { min-width: 9em; }
@container (max-width: 740px) {
  .section-nav { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .card { padding: 12px; }
  .hw-btn, .hw-input { min-height: 42px; }
  .save-bar button { flex: 1; }
  .save-bar span { width: 100%; }
  .kv-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 370px) {
  .section-nav { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

.meter {
  height: 6px;
  background: rgba(148, 163, 184, 0.16);
  border-radius: var(--radius-pill, 3px);
  overflow: hidden;
}

.meter-fill {
  height: 100%;
  background: var(--accent, #3b82f6);
}

.pill {
  font-size: 0.75rem;
  padding: 3px 8px;
  border-radius: var(--radius-pill, 3px);
  border: 1px solid rgba(148, 163, 184, 0.25);
}

.pill.ok {
  color: #86efac;
  border-color: rgba(34, 197, 94, 0.45);
}

.pill.warn {
  color: #fde68a;
  border-color: rgba(245, 158, 11, 0.45);
}

.pill.bad {
  color: #fca5a5;
  border-color: rgba(239, 68, 68, 0.45);
}

.pill.accent {
  color: #93c5fd;
  border-color: rgba(59, 130, 246, 0.5);
}

.tiny-pill {
  font-size: 0.65rem;
  padding: 1px 5px;
}

.mobile-label { display: none; }
@media (max-width: 640px) {
  .save-bar { bottom: calc(76px + env(safe-area-inset-bottom)); }
}
@container (max-width: 620px) {
  .ranking thead { position: absolute; clip-path: inset(50%); width: 1px; overflow: hidden; }
  .ranking tbody tr {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: center;
    border-top: 1px solid var(--border);
    padding-block: 8px;
  }
  .ranking tbody td { border: 0; min-width: 0; padding: 3px; white-space: normal; }
  .ranking td:nth-child(2) { grid-column: 2 / -1; min-width: 0; }
  .ranking td:nth-child(3), .ranking td:nth-child(4) { grid-column: 1 / 3; text-align: left; }
  .ranking td:last-child { grid-column: 3; grid-row: 2 / 4; }
  .mobile-label { display: inline; color: var(--text-muted); }
}
.data-table {
  min-width: 0;
  width: 100%;
  border-collapse: collapse;
  font-size: 0.82rem;
}

.data-table th,
.data-table td {
  padding: 6px 4px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  text-align: left;
}

.data-table .num {
  text-align: right;
  white-space: nowrap;
}

.log-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 360px;
  overflow-y: auto;
}

.log-item {
  border-left: 2px solid var(--accent, #3b82f6);
  padding-left: 8px;
}

.log-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 2px;
}

.log-text {
  font-size: 0.82rem;
}

.muted {
  color: var(--text-muted, #94a3b8);
}

.small {
  font-size: 0.8rem;
}

.tiny {
  font-size: 0.7rem;
}

.err-banner {
  border-color: rgba(239, 68, 68, 0.5);
  color: #fca5a5;
}

.err-text {
  color: #fca5a5;
}

.alias-panel {
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--border, rgba(148, 163, 184, 0.16));
  border-radius: var(--radius-card, 3px);
}

.alias-panel summary {
  cursor: pointer;
  font-weight: 650;
}

.alias-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-block: 8px 10px;
}

.alias-head p {
  margin: 0;
}

.prefix-input {
  display: flex;
  align-items: center;
}

.prefix-tag {
  padding: 6px 8px;
  background: rgba(148, 163, 184, 0.12);
  border: 1px solid var(--border, rgba(148, 163, 184, 0.2));
  border-right: 0;
  border-radius: var(--radius-control, 3px) 0 0 var(--radius-control, 3px);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 0.85rem;
  color: var(--text-muted, #94a3b8);
}

.prefix-input .hw-input {
  flex: 1;
  min-width: 0;
  border-radius: 0 var(--radius-control, 3px) var(--radius-control, 3px) 0;
}
</style>
