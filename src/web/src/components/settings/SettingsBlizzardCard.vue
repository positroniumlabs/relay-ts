<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import type { BlizzardCharacterSnapshot, BlizzardSettings } from '@/src/api/types';

const props = defineProps<{
  blizzard: BlizzardSettings;
  blizzardClientSecret: string;
  dirty: boolean;
  saving: boolean;
  busySaving: boolean;
}>();

const emit = defineEmits<{
  'update:blizzardClientSecret': [value: string];
  save: [];
}>();

const REGIONS = [
  { value: 'eu', label: 'Europe (eu)' },
  { value: 'us', label: 'Americas (us)' },
  { value: 'kr', label: 'Korea (kr)' },
  { value: 'tw', label: 'Taiwan (tw)' },
] as const;

const snapshot = ref<BlizzardCharacterSnapshot | null>(null);
const refreshing = ref(false);
const refreshError = ref('');

async function loadCharacter(): Promise<void> {
  try {
    snapshot.value = await api.blizzard.character();
  } catch {
    // Non-fatal on mount
  }
}

async function refreshNow(): Promise<void> {
  refreshing.value = true;
  refreshError.value = '';
  try {
    const res = await api.blizzard.refresh();
    snapshot.value = res.blizzard;
  } catch (error) {
    refreshError.value = errorMessage(error);
  } finally {
    refreshing.value = false;
  }
}

onMounted(() => {
  void loadCharacter();
});
</script>

<template>
  <section id="settings-blizzard" class="card settings-card">
    <div class="section-head">
      <div>
        <h2>Blizzard API · WoW Forever</h2>
        <p class="muted">
          Ruft Charakter-Infos &amp; Stats aus <strong>World of Warcraft: Forever</strong> ab
          (Namespace <code>profile-forever-{{ props.blizzard.region }}</code>, ohne Realm).
        </p>
      </div>
      <div class="section-actions">
        <span v-if="props.dirty" class="badge tone-warning">Ungespeichert</span>
        <button
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="!props.dirty || props.busySaving"
          @click="emit('save')"
        >
          <span v-if="props.saving" class="spinner" aria-hidden="true"></span>
          Speichern
        </button>
      </div>
    </div>

    <div class="form-grid">
      <label class="field field-toggle">
        <input v-model="props.blizzard.enabled" type="checkbox" />
        <span>Blizzard Charakter-Abfrage aktivieren</span>
      </label>

      <label class="field">
        <span>Region</span>
        <select v-model="props.blizzard.region">
          <option v-for="reg in REGIONS" :key="reg.value" :value="reg.value">{{ reg.label }}</option>
        </select>
      </label>

      <label class="field">
        <span>Vorname (Charaktername)</span>
        <input
          v-model="props.blizzard.character_name"
          type="text"
          maxlength="40"
          placeholder="z. B. Theron"
        />
      </label>

      <label class="field">
        <span>Nachname (Forever-Slug)</span>
        <input
          v-model="props.blizzard.character_surname"
          type="text"
          maxlength="40"
          placeholder="z. B. Sturmsang"
        />
      </label>

      <label class="field">
        <span>Battle.net Client-ID</span>
        <input
          v-model="props.blizzard.client_id"
          type="text"
          autocomplete="off"
          placeholder="aus develop.battle.net"
        />
      </label>

      <label class="field">
        <span>Battle.net Client-Secret (leer = behalten)</span>
        <input
          :value="props.blizzardClientSecret"
          type="password"
          autocomplete="new-password"
          :placeholder="props.blizzard.client_secret_set ? '••••••• gespeichert •••••••' : 'Client-Secret eingeben'"
          @input="emit('update:blizzardClientSecret', ($event.target as HTMLInputElement).value)"
        />
      </label>

      <label class="field">
        <span>Abfrage-Intervall (Sek.)</span>
        <input v-model.number="props.blizzard.interval" type="number" min="30" max="3600" />
      </label>

      <label class="field">
        <span>Namespace (optional, sonst automatisch)</span>
        <input
          v-model="props.blizzard.namespace"
          type="text"
          maxlength="64"
          :placeholder="`profile-forever-${props.blizzard.region}`"
        />
      </label>
    </div>

    <div class="blizzard-status-bar">
      <div class="blizzard-status-info">
        <template v-if="snapshot?.character">
          <img
            v-if="snapshot.character.avatar_url || snapshot.character.bust_url || snapshot.character.render_url"
            :src="snapshot.character.avatar_url || snapshot.character.bust_url || snapshot.character.render_url || undefined"
            :alt="snapshot.character.full_name"
            class="blizzard-avatar"
          />
          <span class="badge tone-ok">{{ snapshot.stale ? 'Cache (veraltet)' : 'Verbunden' }}</span>
          <strong>{{ snapshot.character.title_display || snapshot.character.full_name }}</strong>
          <span class="muted small">
            Lv. {{ snapshot.character.level ?? '–' }}
            <template v-if="snapshot.character.class_name"> · {{ snapshot.character.class_name }}</template>
            <template v-if="snapshot.character.talents"> ({{ snapshot.character.talents }})</template>
            <template v-if="snapshot.character.ruleset"> · {{ snapshot.character.ruleset }}</template>
            <template v-if="snapshot.character.equipped_ilvl"> · iLvl {{ snapshot.character.equipped_ilvl }}</template>
            <template v-if="snapshot.character.stats.health"> · HP {{ snapshot.character.stats.health }}</template>
            <template v-if="snapshot.character.weapon"> · {{ snapshot.character.weapon }}</template>
            <template v-if="snapshot.character.professions_summary"> · {{ snapshot.character.professions_summary }}</template>
          </span>
        </template>
        <template v-else-if="snapshot?.status === 'disabled'">
          <span class="badge">Deaktiviert</span>
          <span class="muted small">Erst aktivieren &amp; speichern, um Charakterdaten abzurufen.</span>
        </template>
        <template v-else-if="refreshError || snapshot?.error">
          <span class="badge tone-error">{{ snapshot?.status === 'not_found' ? 'Nicht gefunden' : 'Fehler' }}</span>
          <span class="muted small">{{ refreshError || snapshot?.error }}</span>
        </template>
        <template v-else>
          <span class="badge">Bereit</span>
          <span class="muted small">Slug: <code>{{ snapshot?.slug || '–' }}</code></span>
        </template>
      </div>

      <button
        type="button"
        class="btn btn-ghost btn-sm"
        :disabled="refreshing || !props.blizzard.enabled || props.dirty"
        :title="props.dirty ? 'Bitte zuerst speichern' : 'Charakterdaten jetzt abrufen'"
        @click="refreshNow"
      >
        <span v-if="refreshing" class="spinner" aria-hidden="true"></span>
        Jetzt abrufen
      </button>
    </div>

    <p class="muted small" style="margin-top: 8px">
      Hinweis: Im Overlay-Studio stehen die Variablen <code v-pre>{{wow_full_name}}</code>,
      <code v-pre>{{wow_level}}</code>, <code v-pre>{{wow_class}}</code>, <code v-pre>{{wow_talents}}</code>,
      <code v-pre>{{wow_ruleset}}</code>, <code v-pre>{{wow_title}}</code>, <code v-pre>{{wow_weapon}}</code>,
      <code v-pre>{{wow_professions}}</code>, <code v-pre>{{wow_ilvl}}</code>, <code v-pre>{{wow_hp}}</code> sowie
      <strong>WoW Forever-HUD</strong> und <strong>WoW Charakter-Modell</strong> zur Verfügung. Charaktere erscheinen laut Blizzard ab Level 10 nach einem Logout.
    </p>
  </section>
</template>

<style scoped>
.blizzard-status-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 14px;
  padding: 10px 12px;
  background: var(--bg-soft, rgba(255, 255, 255, 0.03));
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
}

.blizzard-status-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.blizzard-avatar {
  width: 34px;
  height: 34px;
  border-radius: 3px;
  object-fit: cover;
  border: 1px solid var(--border);
  background: rgba(0, 0, 0, 0.35);
}
</style>
