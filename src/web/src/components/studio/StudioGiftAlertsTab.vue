<script setup lang="ts">
import { computed } from 'vue';
import ColorInput from '@/src/components/ColorInput.vue';
import StudioGroup from '@/src/components/StudioGroup.vue';
import ToggleField from '@/src/components/ToggleField.vue';
import type { GiftAlertAnimation, GiftAlertOverlay, SoundEntry } from '@/src/api/types';
import type { OverlayPosition, Section } from '@/src/overlay-studio';

const props = defineProps<{
  giftAlerts: GiftAlertOverlay;
  positions: { value: OverlayPosition; label: string; glyph: string }[];
  sounds: SoundEntry[];
  sendingTest: boolean;
  panelId: string;
  tabId: string;
  groupOpen: (section: Section, id: string, index: number) => boolean;
}>();

const emit = defineEmits<{
  (e: 'setGroupOpen', section: Section, id: string, open: boolean): void;
  (e: 'sendTest'): void;
}>();

const TEMPLATE_TOKENS: { token: string; label: string }[] = [
  { token: '{{user}}', label: 'Sender' },
  { token: '{{gift}}', label: 'Geschenk' },
  { token: '{{count}}', label: 'Anzahl' },
  { token: '{{combo}}', label: 'Combo' },
  { token: '{{coins}}', label: 'Coins' },
  { token: '{{streamer}}', label: 'Streamer' },
];

const ANIMATIONS: { value: GiftAlertAnimation; label: string }[] = [
  { value: 'slide_up', label: 'Hochgleiten' },
  { value: 'scale', label: 'Pop / Skalieren' },
  { value: 'fade', label: 'Einblenden' },
];

const sfxSounds = computed(() => props.sounds.filter((s) => s.kind === 'sfx'));

function insertToken(token: string): void {
  const cur = props.giftAlerts.template;
  const sep = cur && !cur.endsWith(' ') ? ' ' : '';
  props.giftAlerts.template = `${cur}${sep}${token}`.slice(0, 300);
}
</script>

<template>
  <div
    :id="panelId"
    role="tabpanel"
    :aria-labelledby="tabId"
    tabindex="0"
    class="studio-body"
  >
    <div class="row-actions" style="justify-content: space-between; align-items: center; gap: 12px">
      <ToggleField
        v-model="giftAlerts.enabled"
        label="TokTracker Gift-Alerts aktivieren"
      />
      <button
        type="button"
        class="btn btn-secondary btn-sm"
        :disabled="sendingTest"
        @click="emit('sendTest')"
      >
        <span v-if="sendingTest" class="spinner" aria-hidden="true"></span>
        Test-Alert senden
      </button>
    </div>

    <StudioGroup
      title="Auslöser & Inhalt"
      :open="groupOpen('gift_alerts', 'trigger', 0)"
      @update:open="$emit('setGroupOpen', 'gift_alerts', 'trigger', $event)"
    >
      <div class="studio-grid">
        <div class="field">
          <label for="ga-min-coins">Mindestwert (Coins)</label>
          <input
            id="ga-min-coins"
            v-model.number="giftAlerts.min_coins"
            type="number"
            min="1"
            max="1000000"
          />
          <p class="field-hint">Ab dieser Coin-Summe erscheint das Alert-Popup.</p>
        </div>
        <div class="field">
          <label for="ga-duration">Anzeigedauer (ms)</label>
          <input
            id="ga-duration"
            v-model.number="giftAlerts.duration_ms"
            type="number"
            min="1000"
            max="30000"
            step="250"
          />
        </div>
        <div class="field">
          <label for="ga-combo">Combo-Fenster (ms)</label>
          <input
            id="ga-combo"
            v-model.number="giftAlerts.combo_window_ms"
            type="number"
            min="0"
            max="15000"
            step="250"
          />
          <p class="field-hint">Gleiche Geschenke desselben Senders werden summiert.</p>
        </div>
        <div class="field">
          <label for="ga-sound">Soundboard-Effekt (optional)</label>
          <select id="ga-sound" v-model="giftAlerts.soundboard_sound_id">
            <option value="">Kein Sound-Effekt</option>
            <option v-for="sound in sfxSounds" :key="sound.id" :value="sound.id">
              {{ sound.name }}
            </option>
            <option
              v-if="giftAlerts.soundboard_sound_id && !sfxSounds.some((s) => s.id === giftAlerts.soundboard_sound_id)"
              :value="giftAlerts.soundboard_sound_id"
            >
              {{ giftAlerts.soundboard_sound_id }}
            </option>
          </select>
        </div>
      </div>

      <div class="field">
        <label for="ga-template">Alert-Vorlage</label>
        <input
          id="ga-template"
          v-model="giftAlerts.template"
          type="text"
          maxlength="300"
          spellcheck="false"
        />
        <div class="row-actions" style="flex-wrap: wrap; gap: 6px; margin-top: 6px">
          <button
            v-for="item in TEMPLATE_TOKENS"
            :key="item.token"
            type="button"
            class="btn btn-secondary btn-xs"
            @click="insertToken(item.token)"
          >
            {{ item.label }} <span class="mono">{{ item.token }}</span>
          </button>
        </div>
      </div>

      <div class="studio-grid">
        <ToggleField v-model="giftAlerts.show_icon" label="Gift-Icon anzeigen" />
        <ToggleField
          v-model="giftAlerts.match_all_streamers"
          label="Geschenke aller Streamer anzeigen"
        />
      </div>
    </StudioGroup>

    <StudioGroup
      title="Position & Größe"
      :open="groupOpen('gift_alerts', 'position', 1)"
      @update:open="$emit('setGroupOpen', 'gift_alerts', 'position', $event)"
    >
      <div class="studio-grid">
        <div class="field">
          <label for="ga-pos">Position</label>
          <select id="ga-pos" v-model="giftAlerts.position">
            <option v-for="p in positions" :key="p.value" :value="p.value">
              {{ p.glyph }} {{ p.label }}
            </option>
          </select>
        </div>
        <div class="field">
          <label for="ga-width">Breite (px)</label>
          <input id="ga-width" v-model.number="giftAlerts.width" type="number" min="200" max="1400" />
        </div>
        <div class="field">
          <label for="ga-font">Schriftgröße (px)</label>
          <input id="ga-font" v-model.number="giftAlerts.font_size" type="number" min="10" max="72" />
        </div>
        <div class="field">
          <label for="ga-margin">Außenabstand (px)</label>
          <input id="ga-margin" v-model.number="giftAlerts.margin" type="number" min="0" max="200" />
        </div>
        <div class="field">
          <label for="ga-ox">Offset X (px)</label>
          <input id="ga-ox" v-model.number="giftAlerts.offset_x" type="number" min="-1920" max="1920" />
        </div>
        <div class="field">
          <label for="ga-oy">Offset Y (px)</label>
          <input id="ga-oy" v-model.number="giftAlerts.offset_y" type="number" min="-1080" max="1080" />
        </div>
      </div>
    </StudioGroup>

    <StudioGroup
      title="Design & Animation"
      :open="groupOpen('gift_alerts', 'style', 2)"
      @update:open="$emit('setGroupOpen', 'gift_alerts', 'style', $event)"
    >
      <div class="studio-grid">
        <div class="field">
          <label for="ga-anim">Animation</label>
          <select id="ga-anim" v-model="giftAlerts.animation">
            <option v-for="a in ANIMATIONS" :key="a.value" :value="a.value">
              {{ a.label }}
            </option>
          </select>
        </div>
        <div class="field">
          <label>Hintergrund</label>
          <ColorInput v-model="giftAlerts.bg_color" />
        </div>
        <div class="field">
          <label>Rahmen</label>
          <ColorInput v-model="giftAlerts.border_color" />
        </div>
        <div class="field">
          <label>Akzent / Coins</label>
          <ColorInput v-model="giftAlerts.accent_color" />
        </div>
        <div class="field">
          <label>Textfarbe</label>
          <ColorInput v-model="giftAlerts.text_color" />
        </div>
        <div class="field">
          <label>Glow</label>
          <ColorInput v-model="giftAlerts.glow_color" />
        </div>
      </div>
    </StudioGroup>
  </div>
</template>
