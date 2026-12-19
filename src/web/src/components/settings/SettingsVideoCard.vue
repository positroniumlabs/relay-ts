<script setup lang="ts">
import type { SourceCookieMode, VideoEncoderSetting, VideoPreset, VideoTuneSetting } from '@/src/api/types';

interface VideoModel {
  resolution: string;
  fps: number;
  video_bitrate: number;
  audio_bitrate: number;
  preset: VideoPreset;
  tune?: VideoTuneSetting;
  encoder: VideoEncoderSetting;
}

interface SourceModel {
  reencode: 'off' | 'always' | 'on_reconnect';
  uri_cache_minutes?: number;
  cookie_mode?: SourceCookieMode;
}

interface MultiViewModel {
  max_slots: number;
  keep_pip_on_switch?: boolean;
}

defineProps<{
  video: VideoModel;
  source: SourceModel;
  multiview: MultiViewModel;
  resolutions: string[];
  presets: { value: VideoPreset; label: string }[];
  tunes: { value: VideoTuneSetting; label: string }[];
  encoders: { value: VideoEncoderSetting; label: string }[];
  dirty: boolean;
  saving: boolean;
  busySaving: boolean;
}>();

defineEmits<{
  (e: 'save'): void;
}>();
</script>

<template>
  <section id="settings-video" class="card settings-section" tabindex="-1">
    <div class="card-head">
      <div>
        <h2 class="card-title">Video</h2>
      </div>
      <div class="settings-section-actions">
        <span v-if="dirty" class="badge tone-warning">Ungespeichert</span>
        <span class="badge tone-warning">Neustart erforderlich</span>
        <button
          type="button"
          class="btn btn-secondary btn-sm"
          aria-label="Video speichern"
          :disabled="!dirty || busySaving"
          @click="$emit('save')"
        >
          <span v-if="saving" class="spinner" aria-hidden="true"></span>
          Speichern
        </button>
      </div>
    </div>
    <div class="settings-body">
      <div class="settings-grid">
        <div class="field">
          <label for="video-resolution">Auflösung</label>
          <select id="video-resolution" v-model="video.resolution">
            <option v-for="resolution in resolutions" :key="resolution" :value="resolution">
              {{ resolution }}
            </option>
          </select>
          <p class="field-hint">Hochkant: 720x1280 oder 1080x1920 · Querformat: 1280x720 oder 1920x1080</p>
        </div>
        <div class="field">
          <label for="video-fps">FPS</label>
          <input id="video-fps" v-model.number="video.fps" type="number" min="1" max="60" />
        </div>
        <div class="field">
          <label for="video-bitrate">Video-Bitrate (kbit/s)</label>
          <input id="video-bitrate" v-model.number="video.video_bitrate" type="number" min="500" max="50000" />
        </div>
        <div class="field">
          <label for="audio-bitrate">Audio-Bitrate (kbit/s)</label>
          <input id="audio-bitrate" v-model.number="video.audio_bitrate" type="number" min="32" max="320" />
        </div>
        <div class="field">
          <label for="video-preset">Encoder-Preset</label>
          <select id="video-preset" v-model="video.preset">
            <option v-for="preset in presets" :key="preset.value" :value="preset.value">
              {{ preset.label }}
            </option>
          </select>
          <p class="field-hint">Schnellere Presets reduzieren die CPU-Last.</p>
        </div>
        <div class="field">
          <label for="video-tune">H.264 Tune</label>
          <select id="video-tune" v-model="video.tune">
            <option v-for="tune in tunes" :key="tune.value" :value="tune.value">
              {{ tune.label }}
            </option>
          </select>
          <p class="field-hint">
            „Aus“ ermöglicht B-Frames und Lookahead für bessere Kompressionseffizienz bei gleicher Bitrate.
          </p>
        </div>
        <div class="field">
          <label for="video-encoder">Video-Encoder</label>
          <select id="video-encoder" v-model="video.encoder">
            <option v-for="encoder in encoders" :key="encoder.value" :value="encoder.value">
              {{ encoder.label }}
            </option>
          </select>
          <p class="field-hint">
            Auto nutzt die GPU, wenn der Encoder beim Start verfügbar ist; sonst libx264.
            Ein nicht verfügbarer Encoder fällt automatisch auf libx264 zurück (siehe Logs).
          </p>
        </div>
        <div class="field">
          <label for="source-reencode">Quellen-Re-Encoding</label>
          <select id="source-reencode" v-model="source.reencode">
            <option value="on_reconnect">Nur bei Reconnect (empfohlen)</option>
            <option value="always">Immer</option>
            <option value="off">Nie (Copy)</option>
          </select>
          <p class="field-hint">Verhindert Mid-GOP-Ruckler beim Neustart der TikTok-Quelle.</p>
        </div>
        <div class="field">
          <label for="source-uri-cache-minutes">Live-URI-Cache (Minuten)</label>
          <input
            id="source-uri-cache-minutes"
            v-model.number="source.uri_cache_minutes"
            type="number"
            min="0"
            max="30"
          />
          <p class="field-hint">
            Zwischenspeicher für aufgelöste Stream-URIs (0 = Aus, Standard 3 Min., max. 30 Min.).
            Beschleunigt Kanalwechsel und verhindert TikTok-403-Blocks (wirkt sofort ohne Neustart).
          </p>
        </div>
        <div class="field">
          <label for="source-cookie-mode">TikTok-Session bei Streams &amp; Webcast</label>
          <select id="source-cookie-mode" v-model="source.cookie_mode">
            <option value="fallback">Anonym-First (nur als Fallback bei 18+/Auth)</option>
            <option value="always">Immer mit Session-Cookie</option>
            <option value="never">Nie (rein anonym, kein 18+)</option>
          </select>
          <p class="field-hint">
            Bei „Anonym-First“ erscheint dein TikTok-Konto bei öffentlichen Lives nicht im Raum.
            Die Session wird erst genutzt, wenn ein Stream 18+ oder Login-geschützt ist.
          </p>
        </div>
        <div class="field">
          <label for="multiview-max-slots">MultiView: Max. parallele Slots</label>
          <select id="multiview-max-slots" v-model.number="multiview.max_slots">
            <option :value="1">1 Slot (nur Einzelbild)</option>
            <option :value="2">2 Slots (Splitscreen / PiP)</option>
            <option :value="3">3 Slots</option>
            <option :value="4">4 Slots (2×2-Grid, Standard)</option>
          </select>
          <p class="field-hint">
            Begrenzt die gleichzeitigen TikTok-Live-/Video-Decoder im Compositor (inkl. Studio-PiP-Ebene)
            zum Schutz von CPU und RAM. Im Einzelbild-Modus (1×1) entsteht kein Zusatz-Overhead.
          </p>
        </div>
        <div class="field">
          <label class="checkbox-row" for="multiview-keep-pip">
            <input
              id="multiview-keep-pip"
              v-model="multiview.keep_pip_on_switch"
              type="checkbox"
            />
            <span>PiP-Quelle bei Hauptquellen-Wechsel aktiv lassen</span>
          </label>
          <p class="field-hint">
            Wenn aktiv, läuft ein gesetztes PiP-Video oder PiP-Live beim Wechsel von Streamer, Playlist
            oder Pause-Screen weiter, bis du es explizit stoppst oder leerst.
          </p>
        </div>
      </div>
    </div>
  </section>
</template>
