<script setup lang="ts">
import { computed } from 'vue';
import type {
  PauseAsset,
  PauseSettings,
  PauseSituationConfig,
  PauseSituationKey,
} from '@/src/api/types';
import ToggleField from '@/src/components/ToggleField.vue';

const SITUATION_TABS: Array<{
  id: PauseSituationKey;
  label: string;
  description: string;
  textPlaceholder: string;
  subtextPlaceholder: string;
}> = [
  {
    id: 'manual',
    label: 'Manuelle Pause',
    description: 'Wird gezeigt, wenn du am Desktop oder in der Regie pausierst (Chat läuft weiter).',
    textPlaceholder: 'Stream pausiert',
    subtextPlaceholder: 'Wir sind gleich zurück.',
  },
  {
    id: 'disconnect',
    label: 'Verbindungsverlust',
    description: 'Überbrückt plötzliche Abrisse der TikTok-Quelle während des Reconnects.',
    textPlaceholder: 'Verbindung unterbrochen',
    subtextPlaceholder: 'Stream wird gleich fortgesetzt…',
  },
  {
    id: 'offline',
    label: 'Streamer offline',
    description: 'Wird eingeblendet, wenn der Kanal bestätigt offline ist und auf Neustart wartet.',
    textPlaceholder: 'Streamer ist offline',
    subtextPlaceholder: 'Gleich geht es weiter.',
  },
];

const props = defineProps<{
  pause: PauseSettings;
  situation: PauseSituationKey;
  dirty: boolean;
  saving: boolean;
  busySaving: boolean;
  pauseUploading: 'background' | 'font' | null;
  pauseAsset: PauseAsset | null;
  pausePreviewSource: string;
  pausePreviewIsVideo: boolean;
  pauseAssetMetadata: string;
  pauseComposedUrl: string;
  composedPreviewError: string;
}>();

defineEmits<{
  (e: 'save'): void;
  (e: 'update:situation', value: PauseSituationKey): void;
  (e: 'uploadAsset', kind: 'background' | 'font', event: Event, situation?: PauseSituationKey): void;
  (e: 'removeAsset', kind: 'background' | 'font', situation?: PauseSituationKey): void;
}>();

const activeTabMeta = computed(
  () => SITUATION_TABS.find((tab) => tab.id === props.situation) ?? SITUATION_TABS[0]!,
);

const activeSituation = computed<PauseSituationConfig>(() => {
  if (!props.pause.situations) {
    return props.pause;
  }
  return props.pause.situations[props.situation];
});
</script>

<template>
  <section id="settings-pause" class="card settings-section" tabindex="-1">
    <div class="card-head">
      <div>
        <h2 class="card-title">Pause</h2>
        <p class="card-sub">Eigene Bilder und Texte je Pause-Situation sowie globale Pausenlimits.</p>
      </div>
      <div class="settings-section-actions">
        <span v-if="dirty" class="badge tone-warning">Ungespeichert</span>
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          aria-label="Pause speichern"
          :disabled="!dirty || busySaving"
          @click="$emit('save')"
        >
          <span v-if="saving" class="spinner" aria-hidden="true"></span>
          Speichern
        </button>
      </div>
    </div>
    <div class="settings-body">
      <ToggleField
        v-model="pause.enabled"
        label="Pause-Funktion aktiviert"
      />
      <div class="settings-grid">
        <div class="field">
          <label for="pause-max">Maximale Pausendauer (Minuten, 0 = unbegrenzt)</label>
          <input id="pause-max" v-model.number="pause.max_minutes" type="number" min="0" max="1440" />
        </div>
        <div class="field">
          <label for="pause-grace">Pausenscreen-Verzögerung (Sekunden)</label>
          <input id="pause-grace" v-model.number="pause.grace_seconds" type="number" min="0" max="60" />
          <p class="field-hint">Kurze Unterbrechungen werden überbrückt, bevor der Pausenscreen übernimmt.</p>
        </div>
        <div class="field">
          <label for="pause-disconnect-max">Disconnect-Protection Max (Min., 0 = unbegrenzt)</label>
          <input
            id="pause-disconnect-max"
            v-model.number="pause.disconnect_max_minutes"
            type="number"
            min="0"
            max="1440"
          />
          <p class="field-hint">Maximale Überbrückungszeit bei plötzlichem Verbindungsabbruch.</p>
        </div>
        <div class="field">
          <label for="pause-font">Schriftdatei (TTF/OTF)</label>
          <input
            id="pause-font"
            v-model="pause.font"
            type="text"
            spellcheck="false"
            placeholder="/app/data/pause/font.ttf"
          />
          <div class="pause-upload-row">
            <label class="btn btn-ghost btn-sm">
              <input
                class="sr-only"
                type="file"
                accept=".ttf,.otf,font/ttf,font/otf"
                @change="$emit('uploadAsset', 'font', $event, situation)"
              />
              Schrift hochladen
            </label>
            <button
              v-if="pause.font"
              type="button"
              class="btn btn-ghost btn-sm"
              :disabled="pauseUploading !== null"
              @click="$emit('removeAsset', 'font', situation)"
            >
              Entfernen
            </button>
            <span v-if="pauseUploading === 'font'" class="muted small">Lädt hoch…</span>
          </div>
          <p v-if="pauseAsset?.kind === 'font'" class="field-hint mono">
            {{ pauseAsset.filename }} · {{ Math.round(pauseAsset.size / 1024) }} KB
          </p>
        </div>
      </div>

      <div class="pause-situations-block">
        <div class="pause-upload-row" role="tablist" aria-label="Pause-Situationen">
          <button
            v-for="tab in SITUATION_TABS"
            :key="tab.id"
            type="button"
            role="tab"
            class="chip"
            :class="{ 'is-active': situation === tab.id }"
            :aria-selected="situation === tab.id"
            @click="$emit('update:situation', tab.id)"
          >
            {{ tab.label }}
          </button>
        </div>
        <p class="field-hint">{{ activeTabMeta.description }}</p>

        <div class="settings-grid">
          <div class="field">
            <label :for="`pause-${situation}-text`">Haupttext</label>
            <input
              :id="`pause-${situation}-text`"
              v-model="activeSituation.text"
              type="text"
              :placeholder="activeTabMeta.textPlaceholder"
              maxlength="200"
            />
            <p class="field-hint">Für eigene Texte eine neutrale RELAY-Vorlage oder einen eigenen Hintergrund wählen.</p>
          </div>
          <div class="field">
            <label :for="`pause-${situation}-subtext`">Untertext</label>
            <input
              :id="`pause-${situation}-subtext`"
              v-model="activeSituation.subtext"
              type="text"
              :placeholder="activeTabMeta.subtextPlaceholder"
              maxlength="200"
            />
          </div>
          <div class="field field-span-2">
            <label :for="`pause-${situation}-background`">Hintergrundbild oder -video ({{ activeTabMeta.label }})</label>
            <input
              :id="`pause-${situation}-background`"
              v-model="activeSituation.background"
              type="text"
              spellcheck="false"
              placeholder="z. B. /app/data/pause/background.webm oder https://…/loop.webm"
            />
            <p class="field-hint">
              PNG/JPG/WebP/GIF/MP4/WebM; SVG nur statisch. Leer = Basis-Pausebild bzw. Hintergrundfarbe.
            </p>
            <div class="pause-upload-row">
              <label class="btn btn-ghost btn-sm">
                <input
                  class="sr-only"
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,video/mp4,video/webm,video/quicktime,video/x-matroska"
                  @change="$emit('uploadAsset', 'background', $event, situation)"
                />
                Hintergrund hochladen
              </label>
              <select
                class="btn btn-ghost btn-sm select-template"
                aria-label="RELAY Vorlage auswählen"
                @change="(e) => {
                  const val = (e.target as HTMLSelectElement).value;
                  if (val) {
                    activeSituation.background = val;
                    (e.target as HTMLSelectElement).value = '';
                  }
                }"
              >
                <option value="" disabled selected>🎨 RELAY-Vorlage wählen…</option>
                <optgroup label="Hochformat (9:16 / 720x1280)">
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-vertical-720x1280.mp4">Pausenscreen (MP4 Loop)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-vertical-720x1280.png">Pausenscreen (PNG)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-slate-vertical-720x1280.png">Neutrales Slate (PNG)</option>
                </optgroup>
                <optgroup label="Querformat (16:9 / 1280x720)">
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-horizontal-1280x720.mp4">Standard Pause (MP4 Loop)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-horizontal-1280x720.png">Standard Pause (PNG)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-minimal-1280x720.png">Minimal Pause (PNG)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-studio-1280x720.mp4">Studio Pause (MP4 Loop)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-studio-1280x720.png">Studio Pause (PNG)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-cyber-1280x720.mp4">Cyber / Neon Pause (MP4 Loop)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-pause-cyber-1280x720.png">Cyber / Neon Pause (PNG)</option>
                  <option value="/srv/relay/current/web/dist/slates/relay-slate-horizontal-1280x720.png">Neutrales Slate (PNG)</option>
                </optgroup>
              </select>
              <button
                v-if="activeSituation.background"
                type="button"
                class="btn btn-ghost btn-sm"
                :disabled="pauseUploading !== null"
                @click="$emit('removeAsset', 'background', situation)"
              >
                Entfernen
              </button>
              <span v-if="pauseUploading === 'background'" class="muted small">Lädt hoch…</span>
            </div>
            <div v-if="pausePreviewSource" class="pause-preview">
              <video
                v-if="pausePreviewIsVideo"
                :src="pausePreviewSource"
                controls
                muted
                loop
                playsinline
                preload="metadata"
              ></video>
              <img v-else :src="pausePreviewSource" :alt="`Vorschau ${activeTabMeta.label}`" />
            </div>
            <p v-if="pauseAssetMetadata && pauseAsset?.kind !== 'font'" class="field-hint mono">
              {{ pauseAssetMetadata }}
            </p>
            <p v-if="pauseAsset?.warning" class="alert alert-warn">{{ pauseAsset.warning }}</p>
            <p v-if="pauseComposedUrl" class="field-hint">
              Live-Vorschau „{{ activeTabMeta.label }}“ (noch nicht gespeichert):
            </p>
            <div v-if="pauseComposedUrl" class="pause-preview">
              <img :src="pauseComposedUrl" :alt="`Pausenscreen-Vorschau ${activeTabMeta.label}`" />
            </div>
            <p v-if="composedPreviewError" class="field-hint mono">{{ composedPreviewError }}</p>
          </div>
          <div class="field">
            <label :for="`pause-${situation}-text-color`">Textfarbe</label>
            <input
              :id="`pause-${situation}-text-color`"
              v-model="activeSituation.text_color"
              type="text"
              :placeholder="pause.text_color || 'white'"
              spellcheck="false"
            />
          </div>
          <div class="field">
            <label :for="`pause-${situation}-color`">Hintergrundfarbe (Fallback)</label>
            <input
              :id="`pause-${situation}-color`"
              v-model="activeSituation.color"
              type="text"
              spellcheck="false"
              :placeholder="pause.color || '0x101820'"
            />
          </div>
          <div class="field">
            <label :for="`pause-${situation}-fit`">Bildanpassung</label>
            <select :id="`pause-${situation}-fit`" v-model="activeSituation.fit">
              <option :value="undefined">Standard ({{ pause.fit }})</option>
              <option value="cover">Ausfüllen (cover, beschneidet)</option>
              <option value="contain">Einpassen (contain, Ränder)</option>
              <option value="stretch">Strecken (exakt füllen)</option>
            </select>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>
