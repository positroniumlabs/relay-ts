<script setup lang="ts">
import { computed, ref } from 'vue';
import { api, errorMessage } from '@/src/api/client';
import ColorInput from '@/src/components/ColorInput.vue';
import StudioGroup from '@/src/components/StudioGroup.vue';
import ToggleField from '@/src/components/ToggleField.vue';
import { useStore } from '@/src/composables/useStore';
import { useToast } from '@/src/composables/useToast';
import type {
  OverlayLayer,
  OverlayLayerKind,
  OverlayLayerStats,
  OverlayLayerVisibility,
  OverlayMediaEntry,
  OverlayMediaPatch,
} from '@/src/api/types';
import type { Section } from '@/src/overlay-studio';

const LAYER_TEMPLATES: {
  id: string;
  label: string;
  description: string;
  build: () => Omit<OverlayLayer, 'id' | 'z_index'>;
}[] = [
  {
    id: 'lower-third',
    label: 'Lower Third Pro',
    description: 'Edle Namens-/Titel-Karte unten links',
    build: () => ({
      name: 'Lower Third',
      kind: 'card',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 4,
      y: 80,
      width: 44,
      height: 12,
      opacity: 1,
      text: '{{streamer}} · {{tiktok}}',
      subtext: '{{title}}',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#0f172a@0.88',
        bg_gradient_end: '#1e293b@0.88',
        border_color: '#3b82f6@0.6',
        border_width: 2,
        border_radius: 10,
        glow_color: '#3b82f6@0.35',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1@0.9',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 24,
        subtext_size: 16,
        font_weight: 'bold',
        align: 'left',
        padding: 14,
      },
      animation: { enter: 'slide_left', enter_ms: 300, loop: 'none' },
    }),
  },
  {
    id: 'coin-goal',
    label: 'Coin-Goal Balken',
    description: 'Fortschrittsbalken live an Einnahmen-Coins gekoppelt',
    build: () => ({
      name: 'Coin-Ziel',
      kind: 'progress_bar',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 54,
      y: 4,
      width: 42,
      height: 12,
      opacity: 1,
      text: 'Tagesziel',
      subtext: 'Live-Zuschauer: {{viewers}} · {{money}}',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#0b1018@0.84',
        bg_gradient_end: '',
        border_color: '#3b82f6@0.5',
        border_width: 1,
        border_radius: 10,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#94a3b8@0.95',
        accent_color: '#22c55e',
        track_color: '#ffffff@0.15',
        font_size: 20,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'fade', enter_ms: 250, loop: 'none' },
    }),
  },
  {
    id: 'live-ticker',
    label: 'News-/Queue-Ticker',
    description: 'Durchlaufender Info-Balken unten',
    build: () => ({
      name: 'Stream-Ticker',
      kind: 'ticker',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 0,
      y: 94,
      width: 100,
      height: 6,
      opacity: 0.96,
      text: 'LIVE: {{streamer}} · Aktuell: {{queue_current}} · Als Nächstes: {{queue_next}} · Musik: {{music}}',
      subtext: '',
      speed: 85,
      separator: '   ◆   ',
      goal_source: 'manual',
      goal_target: 100,
      goal_value: 0,
      goal_unit: 'Pts',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#090d14@0.88',
        bg_gradient_end: '#111827@0.88',
        border_color: '#3b82f6@0.4',
        border_width: 1,
        border_radius: 0,
        glow_color: '',
        text_color: '#f8fafc',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 20,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'slide_up', enter_ms: 250, loop: 'none' },
    }),
  },
  {
    id: 'pause-hud',
    label: 'Pause-HUD Karte',
    description: 'Nur während Pause sichtbar (zeigt Song & Nächster)',
    build: () => ({
      name: 'Pause-Info',
      kind: 'card',
      enabled: true,
      locked: false,
      visible_when: 'paused',
      x: 24,
      y: 74,
      width: 52,
      height: 14,
      opacity: 1,
      text: 'Kurze Pause · Musik: {{music}}',
      subtext: 'Gleich geht es weiter mit: {{queue_current}}',
      speed: 90,
      separator: '   •   ',
      goal_source: 'manual',
      goal_target: 100,
      goal_value: 0,
      goal_unit: '',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#0f172a@0.9',
        bg_gradient_end: '#1e1b4b@0.88',
        border_color: '#f59e0b@0.65',
        border_width: 2,
        border_radius: 12,
        glow_color: '#f59e0b@0.35',
        text_color: '#ffffff',
        subtext_color: '#fde68a',
        accent_color: '#f59e0b',
        track_color: '#ffffff@0.14',
        font_size: 22,
        subtext_size: 15,
        font_weight: 'bold',
        align: 'center',
        padding: 14,
      },
      animation: { enter: 'scale', enter_ms: 280, loop: 'glow' },
    }),
  },
  {
    id: 'video-frame-neon',
    label: 'Video-Rahmen (Neon)',
    description: 'Leuchtender Rahmen um das Video (folgt Video-Layout)',
    build: () => ({
      name: 'Video-Rahmen',
      kind: 'video_frame',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 10,
      y: 5,
      width: 80,
      height: 90,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'manual',
      goal_target: 100,
      goal_value: 0,
      goal_unit: '',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      frame_style: 'neon_pulse',
      frame_follow_video: true,
      frame_padding: 0,
      style: {
        bg_color: 'rgba(0,0,0,0)',
        bg_gradient_end: '',
        border_color: '#3b82f6',
        border_width: 5,
        border_radius: 14,
        glow_color: '#3b82f6@0.8',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1@0.9',
        accent_color: '#38bdf8',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'fade', enter_ms: 250, loop: 'glow' },
    }),
  },
  {
    id: 'video-frame-hud',
    label: 'Kamera-Ecken (HUD)',
    description: 'Studio-Eckklammern mit optionalem Live-Label',
    build: () => ({
      name: 'HUD-Rahmen',
      kind: 'video_frame',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 10,
      y: 5,
      width: 80,
      height: 90,
      opacity: 1,
      text: 'LIVE · {{streamer}}',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'manual',
      goal_target: 100,
      goal_value: 0,
      goal_unit: '',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      frame_style: 'corners',
      frame_follow_video: true,
      frame_padding: 2,
      style: {
        bg_color: 'rgba(0,0,0,0)',
        bg_gradient_end: '',
        border_color: '#3b82f6@0.7',
        border_width: 5,
        border_radius: 10,
        glow_color: '#38bdf8@0.45',
        text_color: '#f8fafc',
        subtext_color: '#cbd5e1',
        accent_color: '#38bdf8',
        track_color: '#ffffff@0.14',
        font_size: 15,
        subtext_size: 13,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'fade', enter_ms: 250, loop: 'none' },
    }),
  },
  {
    id: 'gift-counter',
    label: 'Gift Counter Pro',
    description: 'Live Gift-Zähler, Top-Geschenk & Ziel-Fortschritt',
    build: () => ({
      name: 'Gift Counter Pro',
      kind: 'progress_bar',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 4,
      y: 12,
      width: 34,
      height: 11,
      opacity: 1,
      text: '{{gifts}} Gifts · {{coins}} Coins',
      subtext: 'Top: {{top_gift}} ({{top_gifter}})',
      speed: 90,
      separator: '   •   ',
      goal_source: 'gifts',
      goal_target: 500,
      goal_value: 0,
      goal_unit: 'Gifts',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: '#0f172a@0.9',
        bg_gradient_end: '#1e1b4b@0.9',
        border_color: '#f59e0b@0.65',
        border_width: 2,
        border_radius: 10,
        glow_color: '#f59e0b@0.35',
        text_color: '#ffffff',
        subtext_color: '#fde68a@0.95',
        accent_color: '#f59e0b',
        track_color: '#ffffff@0.15',
        font_size: 20,
        subtext_size: 13,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'slide_left', enter_ms: 300, loop: 'glow' },
    }),
  },
  {
    id: 'media-container',
    label: 'Medien-Layer (GIFs & Bilder)',
    description: 'Verwaltet alle gepinnten GIFs & Bilder gemeinsam in einer Ebene',
    build: () => ({
      name: 'Medien',
      kind: 'media',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      media_id: '',
      media_fit: 'contain',
      avoid_video: false,
      style: {
        bg_color: 'rgba(0,0,0,0)',
        bg_gradient_end: '',
        border_color: 'rgba(0,0,0,0)',
        border_width: 0,
        border_radius: 10,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'center',
        padding: 0,
      },
      animation: { enter: 'fade', enter_ms: 250, loop: 'none' },
    }),
  },
  {
    id: 'music-now-playing',
    label: 'Musik-Banner (bei Musik)',
    description: 'Blendet einen Now-Playing-Banner automatisch ein, sobald Soundboard-Musik läuft',
    build: () => ({
      name: 'Now Playing (Musik)',
      kind: 'card',
      enabled: true,
      locked: false,
      visible_when: 'music_playing',
      x: 4,
      y: 86,
      width: 34,
      height: 10,
      opacity: 0.96,
      text: '♫ {{music}}',
      subtext: 'Stream läuft: {{uptime}} · {{state}}',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(15,23,42,0.88)',
        bg_gradient_end: 'rgba(30,58,138,0.84)',
        border_color: '#38bdf8',
        border_width: 2,
        border_radius: 8,
        glow_color: '#38bdf8@0.38',
        text_color: '#ffffff',
        subtext_color: '#bae6fd',
        accent_color: '#38bdf8',
        track_color: '#ffffff@0.14',
        font_size: 20,
        subtext_size: 13,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'slide_up', enter_ms: 300, loop: 'none' },
    }),
  },
  {
    id: 'clock-badge',
    label: 'Uhrzeit',
    description: 'Aktuelle Uhrzeit & Datum als frei platzierbare Pro-Ebene',
    build: () => ({
      name: 'Uhrzeit',
      kind: 'text',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 78,
      y: 4,
      width: 18,
      height: 8,
      opacity: 1,
      text: '{{time}}',
      subtext: '{{date}}',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(0,0,0,0.55)',
        bg_gradient_end: '',
        border_color: 'rgba(59,130,246,0.45)',
        border_width: 1,
        border_radius: 8,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 26,
        subtext_size: 13,
        font_weight: 'bold',
        align: 'right',
        padding: 10,
      },
      animation: { enter: 'fade', enter_ms: 200, loop: 'none' },
    }),
  },
  {
    id: 'earnings-text',
    label: 'Einnahmen-Text',
    description: 'Mehrzeilige TokTracker-Einnahmen (Coins, Umsatz, Queue)',
    build: () => ({
      name: 'Einnahmen-Text',
      kind: 'text',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 4,
      y: 4,
      width: 34,
      height: 11,
      opacity: 1,
      text: '{{net}} € · {{coins}} Coins',
      subtext: '{{earnings_period}} · {{viewers}} Zuschauer',
      speed: 90,
      separator: '   •   ',
      goal_source: 'net',
      goal_target: 250,
      goal_value: 0,
      goal_unit: '€',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(0,0,0,0.55)',
        bg_gradient_end: '',
        border_color: 'rgba(59,130,246,0.45)',
        border_width: 1,
        border_radius: 8,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 22,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 10,
      },
      animation: { enter: 'fade', enter_ms: 200, loop: 'none' },
    }),
  },
  {
    id: 'system-logo',
    label: 'System-Logo (logo.png)',
    description: 'Zeigt das eingebaute RELAY-Logo frei positionierbar an',
    build: () => ({
      name: 'Logo',
      kind: 'media',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 4,
      y: 4,
      width: 12,
      height: 16,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      media_id: 'logo.png',
      media_fit: 'contain',
      style: {
        bg_color: 'rgba(0,0,0,0)',
        bg_gradient_end: '',
        border_color: 'rgba(0,0,0,0)',
        border_width: 0,
        border_radius: 0,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'center',
        padding: 0,
      },
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    }),
  },
  {
    id: 'version-badge',
    label: 'Version-Badge',
    description: 'Kompaktes RELAY-Versionsbadge',
    build: () => ({
      name: 'Version',
      kind: 'text',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 80,
      y: 92,
      width: 17,
      height: 5,
      opacity: 1,
      text: 'RELAY v{{version}}',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(0,0,0,0.4)',
        bg_gradient_end: '',
        border_color: 'rgba(0,0,0,0)',
        border_width: 0,
        border_radius: 6,
        glow_color: '',
        text_color: 'rgba(255,255,255,0.75)',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 12,
        font_weight: 'bold',
        align: 'right',
        padding: 6,
      },
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    }),
  },
  {
    id: 'status-hud',
    label: 'Status-HUD',
    description: 'Live-Pill mit Stream-Status, Handle, Zuschauerzahl und Uptime',
    build: () => ({
      name: 'Status-HUD',
      kind: 'status_hud',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 2,
      y: 2,
      width: 26,
      height: 5,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      show_goal_bar: false,
      queue_max_entries: 5,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(12,15,22,0.64)',
        bg_gradient_end: '',
        border_color: 'rgba(255,255,255,0.12)',
        border_width: 1,
        border_radius: 18,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#22d3ee',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 12,
        font_weight: 'bold',
        align: 'left',
        padding: 14,
      },
      animation: { enter: 'fade', enter_ms: 200, loop: 'none' },
    }),
  },
  {
    id: 'earnings-hud',
    label: 'Einnahmen-HUD',
    description: 'Kompakte TokTracker-Pill mit Coins, Betrag und optionalem Zielbalken',
    build: () => ({
      name: 'Einnahmen-HUD',
      kind: 'earnings_hud',
      enabled: true,
      locked: false,
      visible_when: 'earnings_available',
      x: 74,
      y: 2,
      width: 24,
      height: 6,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'net',
      goal_target: 250,
      goal_value: 0,
      goal_unit: '€',
      show_percent: true,
      show_goal_bar: true,
      queue_max_entries: 5,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(12,15,22,0.64)',
        bg_gradient_end: '',
        border_color: 'rgba(255,255,255,0.12)',
        border_width: 1,
        border_radius: 14,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#22d3ee',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 12,
        font_weight: 'bold',
        align: 'left',
        padding: 14,
      },
      animation: { enter: 'fade', enter_ms: 200, loop: 'none' },
    }),
  },
  {
    id: 'music-hud',
    label: 'Musik-HUD',
    description: 'Zeigt den aktiven Soundboard-Track automatisch während der Wiedergabe',
    build: () => ({
      name: 'Musik-HUD',
      kind: 'music_hud',
      enabled: true,
      locked: false,
      visible_when: 'music_playing',
      x: 74,
      y: 10,
      width: 24,
      height: 5,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      show_goal_bar: false,
      queue_max_entries: 5,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(12,15,22,0.64)',
        bg_gradient_end: '',
        border_color: 'rgba(255,255,255,0.12)',
        border_width: 1,
        border_radius: 18,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#22d3ee',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 12,
        font_weight: 'bold',
        align: 'left',
        padding: 14,
      },
      animation: { enter: 'fade', enter_ms: 200, loop: 'none' },
    }),
  },
  {
    id: 'queue-hud',
    label: 'Queue-HUD',
    description: 'Regie-Queue Leiste mit aktivem Eintrag und Zähler',
    build: () => ({
      name: 'Regie-Queue',
      kind: 'queue_hud',
      enabled: true,
      locked: false,
      visible_when: 'queue_active',
      x: 72,
      y: 88,
      width: 26,
      height: 8,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      show_goal_bar: false,
      queue_max_entries: 5,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(12,15,22,0.64)',
        bg_gradient_end: '',
        border_color: 'rgba(255,255,255,0.12)',
        border_width: 1,
        border_radius: 14,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#22d3ee',
        track_color: '#ffffff@0.14',
        font_size: 16,
        subtext_size: 12,
        font_weight: 'bold',
        align: 'left',
        padding: 14,
      },
      animation: { enter: 'fade', enter_ms: 200, loop: 'none' },
    }),
  },
  {
    id: 'live-chat',
    label: 'Live-Chat',
    description: 'Frei skalierbares Chat-Panel mit Blasen, Timestamps & Badges',
    build: () => ({
      name: 'Live-Chat',
      kind: 'chat',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 3,
      y: 44,
      width: 34,
      height: 50,
      opacity: 1,
      text: '',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      show_goal_bar: false,
      queue_max_entries: 5,
      chat_style: 'bubbles',
      chat_max_lines: 8,
      chat_show_timestamps: false,
      chat_show_tiers: true,
      chat_show_stats: false,
      chat_name_colors: true,
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'black@0.45',
        bg_gradient_end: '',
        border_color: 'rgba(255,255,255,0.12)',
        border_width: 0,
        border_radius: 10,
        glow_color: '',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#3b82f6',
        track_color: '#ffffff@0.14',
        font_size: 20,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 12,
      },
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    }),
  },
  {
    id: 'gift-alerts',
    label: 'Gift-Alerts',
    description: 'Live-Popup für eingegangene TikTok-Gifts mit Combo-Zähler & SFX',
    build: () => ({
      name: 'Gift-Alerts',
      kind: 'gift_alerts',
      enabled: true,
      locked: false,
      visible_when: 'always',
      x: 63,
      y: 8,
      width: 34,
      height: 10,
      opacity: 1,
      text: '{{user}} · {{count}}× {{gift}} (+{{coins}} Coins)',
      subtext: '',
      speed: 90,
      separator: '   •   ',
      goal_source: 'coins',
      goal_target: 10000,
      goal_value: 0,
      goal_unit: 'Coins',
      show_percent: true,
      show_goal_bar: false,
      queue_max_entries: 5,
      gift_min_coins: 1,
      gift_duration_ms: 4500,
      gift_combo_window_ms: 3000,
      gift_show_icon: true,
      gift_match_all_streamers: false,
      gift_soundboard_sound_id: '',
      gift_animation: 'slide_up',
      countdown_mode: 'duration',
      countdown_seconds: 300,
      countdown_started_at: '',
      countdown_until: '',
      style: {
        bg_color: 'rgba(15,23,42,0.92)',
        bg_gradient_end: '',
        border_color: 'rgba(59,130,246,0.7)',
        border_width: 1.5,
        border_radius: 12,
        glow_color: '#3b82f6@0.55',
        text_color: '#ffffff',
        subtext_color: '#cbd5e1',
        accent_color: '#f59e0b',
        track_color: '#ffffff@0.14',
        font_size: 22,
        subtext_size: 14,
        font_weight: 'bold',
        align: 'left',
        padding: 14,
      },
      animation: { enter: 'none', enter_ms: 0, loop: 'none' },
    }),
  },
];

type VariableCategory = 'stream' | 'earnings' | 'chat' | 'regie' | 'tech';

interface LayerVariableItem {
  token: string;
  label: string;
  category: VariableCategory;
  sample: string;
  hint: string;
}

const VARIABLE_CATEGORIES: { id: VariableCategory | 'all'; label: string }[] = [
  { id: 'all', label: 'Alle' },
  { id: 'stream', label: 'Stream' },
  { id: 'earnings', label: 'Einnahmen & Gifts' },
  { id: 'chat', label: 'Chat' },
  { id: 'regie', label: 'Regie & Audio' },
  { id: 'tech', label: 'Technik & Goal' },
];

const VARIABLES: LayerVariableItem[] = [
  // Stream
  { token: '{{streamer}}', label: 'Streamer', category: 'stream', sample: 'Beispiel-Streamer', hint: 'Anzeigename des aktiven Streamers' },
  { token: '{{tiktok}}', label: 'Handle', category: 'stream', sample: '@beispiel', hint: 'TikTok-Handle mit @' },
  { token: '{{title}}', label: 'Titel', category: 'stream', sample: 'Late Night Live Stream', hint: 'Aktiver Streamtitel' },
  { token: '{{viewers}}', label: 'Zuschauer', category: 'stream', sample: '344', hint: 'Aktuelle Live-Zuschauer' },
  { token: '{{peak_viewers}}', label: 'Zuschauer-Peak', category: 'stream', sample: '412', hint: 'Max. Zuschauer in der Session' },
  { token: '{{followers}}', label: 'Follower', category: 'stream', sample: '76.800', hint: 'Follower-Stand des Streamers' },
  { token: '{{state}}', label: 'Status', category: 'stream', sample: 'LIVE', hint: 'Zustand (LIVE / PAUSE / RECONNECT / OFFLINE)' },
  { token: '{{uptime}}', label: 'Laufzeit', category: 'stream', sample: '01:02:03', hint: 'Laufende Stream-/Session-Zeit' },
  { token: '{{scene}}', label: 'Szene', category: 'stream', sample: 'Standard', hint: 'Name der aktiven Overlay-Szene' },
  { token: '{{playlist}}', label: 'Playlist', category: 'stream', sample: 'Abend-Rotation', hint: 'Aktive Playlist' },
  { token: '{{playlist_pos}}', label: 'Playlist-Pos', category: 'stream', sample: '2/6', hint: 'Position in der Playlist (Aktuell/Gesamt)' },

  // Einnahmen & Gifts
  { token: '{{coins}}', label: 'Coins', category: 'earnings', sample: '42.505', hint: 'Coins im ausgewählten Zeitraum' },
  { token: '{{session_coins}}', label: 'Session-Coins', category: 'earnings', sample: '2.450', hint: 'Coins der laufenden TikTok-Session' },
  { token: '{{coins_delta}}', label: 'Coins-Delta', category: 'earnings', sample: '+1.250', hint: 'Coin-Zuwachs aus dem Verlauf' },
  { token: '{{money}}', label: 'Netto-Umsatz', category: 'earnings', sample: '42,50 €', hint: 'Formatierter Nettoumsatz mit Währung' },
  { token: '{{net}}', label: 'Netto (Zahl)', category: 'earnings', sample: '42,50', hint: 'Nettoumsatz ohne Währungssymbol' },
  { token: '{{gross}}', label: 'Brutto (Zahl)', category: 'earnings', sample: '85,00', hint: 'Bruttoumsatz ohne Währungssymbol' },
  { token: '{{session_net}}', label: 'Session-Netto', category: 'earnings', sample: '12,40', hint: 'Nettoumsatz der laufenden Session' },
  { token: '{{session_gross}}', label: 'Session-Brutto', category: 'earnings', sample: '24,80', hint: 'Bruttoumsatz der laufenden Session' },
  { token: '{{money_gross}}', label: 'Brutto-Umsatz', category: 'earnings', sample: '85,00 €', hint: 'Formatierter Bruttoumsatz mit Währung' },
  { token: '{{currency}}', label: 'Währung', category: 'earnings', sample: 'EUR', hint: 'Aktive Währung (EUR/USD)' },
  { token: '{{earnings_period}}', label: 'Zeitraum', category: 'earnings', sample: 'Heute', hint: 'Gewählter Einnahmen-Zeitraum' },
  { token: '{{gifts}}', label: 'Gifts', category: 'earnings', sample: '148', hint: 'Gift-Events im Zeitraum' },
  { token: '{{gifts_sent}}', label: 'Gift-Stückzahl', category: 'earnings', sample: '412', hint: 'Gesamte gesendete Stückzahl' },
  { token: '{{gifters}}', label: 'Gifter', category: 'earnings', sample: '64', hint: 'Eindeutige Gifter' },
  { token: '{{session_gifts}}', label: 'Session-Gifts', category: 'earnings', sample: '148', hint: 'Gifts in der laufenden Session' },
  { token: '{{top_gift}}', label: 'Top-Gift', category: 'earnings', sample: 'Galaxy', hint: 'Wertvollstes Gift' },
  { token: '{{top_gift_coins}}', label: 'Top-Gift Coins', category: 'earnings', sample: '1.000', hint: 'Coins des Top-Gifts' },
  { token: '{{top_gift_count}}', label: 'Top-Gift Anzahl', category: 'earnings', sample: '3', hint: 'Häufigkeit des Top-Gifts' },
  { token: '{{top_gifter}}', label: 'Top-Gifter', category: 'earnings', sample: '@max_live', hint: 'Führender Gifter' },
  { token: '{{last_gift}}', label: 'Letztes Gift', category: 'earnings', sample: '1× Rose', hint: 'Zuletzt empfangenes Gift' },
  { token: '{{last_gift_user}}', label: 'Letzter Gifter', category: 'earnings', sample: '@lisa_99', hint: 'Absender des letzten Gifts' },

  // Chat
  { token: '{{chat_messages}}', label: 'Chat-Nachrichten', category: 'chat', sample: '1.284', hint: 'Empfangene Chat-Nachrichten der Session' },
  { token: '{{chat_rate}}', label: 'Chat/Min', category: 'chat', sample: '18', hint: 'Aktuelle Chat-Rate pro Minute' },
  { token: '{{chat_peak_rate}}', label: 'Chat-Peak/Min', category: 'chat', sample: '42', hint: 'Spitzen-Chat-Rate (30 Min)' },
  { token: '{{unique_chatters}}', label: 'Aktive Chatter', category: 'chat', sample: '96', hint: 'Eindeutige Chatter im 30-Min-Fenster' },
  { token: '{{top_chatter}}', label: 'Top-Chatter', category: 'chat', sample: 'max_live (24)', hint: 'Aktivster Chatter im Fenster' },

  // Regie & Audio
  { token: '{{queue}}', label: 'Regie-Queue', category: 'regie', sample: '▶ Live-Stream → Highlight Clip', hint: 'Kompakte Vorschau der nächsten Einträge' },
  { token: '{{queue_lines}}', label: 'Queue (Mehrzeilig)', category: 'regie', sample: '▶ Live-Stream\nHighlight Clip', hint: 'Laufender und nächste Einträge mehrzeilig (max. 5)' },
  { token: '{{queue_current}}', label: 'Regie aktuell', category: 'regie', sample: 'Live-Stream', hint: 'Aktueller Eintrag der Regie-Queue' },
  { token: '{{queue_next}}', label: 'Regie nächster', category: 'regie', sample: 'Highlight Clip', hint: 'Nächster Eintrag in der Regie-Queue' },
  { token: '{{queue_index}}', label: 'Queue-Pos', category: 'regie', sample: '1', hint: 'Aktuelle Position (1-basiert)' },
  { token: '{{queue_count}}', label: 'Queue-Länge', category: 'regie', sample: '4', hint: 'Gesamtanzahl Einträge in der Queue' },
  { token: '{{media_name}}', label: 'Video-Datei', category: 'regie', sample: 'Intro-Clip.mp4', hint: 'Laufendes lokales Video' },
  { token: '{{media_remaining}}', label: 'Video-Restzeit', category: 'regie', sample: '03:45', hint: 'Verbleibende Videolaufzeit' },
  { token: '{{media_duration}}', label: 'Video-Dauer', category: 'regie', sample: '05:00', hint: 'Gesamtdauer des laufenden Videos' },
  { token: '{{music}}', label: 'Musik', category: 'regie', sample: 'Synthwave Mix', hint: 'Aktiver Soundboard-Musiktrack' },
  { token: '{{soundboard_sfx}}', label: 'Aktives SFX', category: 'regie', sample: 'Airhorn', hint: 'Gerade abgespieltes SFX-Pad' },

  // Technik & Goal
  { token: '{{time}}', label: 'Uhrzeit', category: 'tech', sample: '21:45:00', hint: 'Aktuelle Uhrzeit (HH:MM:SS)' },
  { token: '{{time_short}}', label: 'Uhrzeit (kurz)', category: 'tech', sample: '21:45', hint: 'Aktuelle Uhrzeit ohne Sekunden (HH:MM)' },
  { token: '{{date}}', label: 'Datum', category: 'tech', sample: '07.12.2026', hint: 'Aktuelles Datum (TT.MM.JJJJ)' },
  { token: '{{countdown}}', label: 'Timer', category: 'tech', sample: '05:00', hint: 'Aktueller Countdown / Timer-Wert' },
  { token: '{{goal_value}}', label: 'Goal-Stand', category: 'tech', sample: '6.400', hint: 'Aktueller Wert des Goal-Balkens' },
  { token: '{{goal_target}}', label: 'Goal-Ziel', category: 'tech', sample: '10.000', hint: 'Zielwert des Goal-Balkens' },
  { token: '{{goal_percent}}', label: 'Goal-%', category: 'tech', sample: '64%', hint: 'Fortschritt in Prozent' },
  { token: '{{fps}}', label: 'FPS', category: 'tech', sample: '30', hint: 'Aktuelle Sink-Framerate' },
  { token: '{{bitrate}}', label: 'Bitrate', category: 'tech', sample: '4500', hint: 'Sink-Bitrate in kbit/s' },
  { token: '{{source_bitrate}}', label: 'Quell-Bitrate', category: 'tech', sample: '3200', hint: 'TikTok-Quellbitrate in kbit/s' },
  { token: '{{resolution}}', label: 'Auflösung', category: 'tech', sample: '1920x1080', hint: 'Ausgabeauflösung' },
  { token: '{{delay_seconds}}', label: 'Delay (s)', category: 'tech', sample: '0', hint: 'Aktiver Delay-Buffer in Sekunden' },
  { token: '{{reconnects}}', label: 'Reconnects', category: 'tech', sample: '0', hint: 'Quell-Reconnects der Session' },
  { token: '{{recording_status}}', label: 'Aufnahme', category: 'tech', sample: 'REC', hint: 'REC bei laufender Aufnahme, sonst –' },
  { token: '{{version}}', label: 'Version', category: 'tech', sample: '0.55.1', hint: 'RELAY-Version' },
];

const VISIBILITY_GROUPS: {
  label: string;
  options: { value: OverlayLayerVisibility; label: string }[];
}[] = [
  {
    label: 'Standard',
    options: [{ value: 'always', label: 'Immer anzeigen' }],
  },
  {
    label: 'Stream & Status',
    options: [
      { value: 'live', label: 'Nur wenn Live' },
      { value: 'paused', label: 'Nur während Pause' },
      { value: 'manual_pause', label: 'Nur bei manueller Pause' },
      { value: 'disconnect', label: 'Nur bei Verbindungsverlust' },
      { value: 'offline', label: 'Nur wenn Streamer offline' },
      { value: 'streamer_selected', label: 'Nur wenn Streamer aktiv ist' },
    ],
  },
  {
    label: 'Musik & Soundboard',
    options: [
      { value: 'music_playing', label: 'Nur wenn Musik läuft' },
      { value: 'music_paused', label: 'Nur wenn Musik pausiert ist' },
      { value: 'soundboard_active', label: 'Nur wenn Musik oder SFX läuft' },
    ],
  },
  {
    label: 'Medien, Regie & Aktivität',
    options: [
      { value: 'media_playing', label: 'Nur bei lokalem Video' },
      { value: 'queue_active', label: 'Nur bei aktiver Regie-Queue' },
      { value: 'recording', label: 'Nur während Aufnahme (REC)' },
      { value: 'chat_active', label: 'Nur bei Chat-Aktivität' },
      { value: 'gift_received', label: 'Nur wenn Gifts vorhanden' },
      { value: 'earnings_available', label: 'Nur wenn TokTracker-Daten vorhanden' },
    ],
  },
];

const KIND_LABELS: Record<OverlayLayerKind, string> = {
  card: 'Karte / Box',
  text: 'Freitext / Variablen',
  ticker: 'Lauftext (Ticker)',
  progress_bar: 'Ziel-Balken (Goal)',
  countdown: 'Timer / Countdown',
  video_frame: 'Videoframe-Rahmen',
  media: 'Medien-Ebene (GIFs & Bilder)',
  status_hud: 'Status-HUD (Live · Streamer · Uptime)',
  earnings_hud: 'Einnahmen-HUD (Coins · Umsatz · Ziel)',
  music_hud: 'Musik-HUD (Now Playing)',
  queue_hud: 'Queue-HUD (Regie-Leiste)',
  chat: 'Live-Chat Panel',
  gift_alerts: 'Gift-Alerts (TokTracker)',
};

const props = defineProps<{
  layers: OverlayLayer[];
  selectedId: string | null;
  selectedIds: string[];
  selectedMediaId?: string | null;
  layerStats: OverlayLayerStats | null;
  chatTest?: { username: string; text: string };
  sounds?: { id: string; name: string }[];
  sendingTest?: boolean;
  sendingGiftTest?: boolean;
  panelId: string;
  tabId: string;
  groupOpen: (section: Section, name: string, fallbackIdx: number) => boolean;
}>();

const emit = defineEmits<{
  (e: 'setGroupOpen', section: Section, name: string, open: boolean): void;
  (e: 'addKind', kind: OverlayLayerKind): void;
  (e: 'addTemplate', template: Omit<OverlayLayer, 'id' | 'z_index'>): void;
  (e: 'consolidateMedia'): void;
  (e: 'update:selectedMediaId', id: string | null): void;
  (e: 'alignSelected', edge: 'left' | 'center_x' | 'right' | 'top' | 'center_y' | 'bottom'): void;
  (e: 'exportPack'): void;
  (e: 'importPack', file: File): void;
  (e: 'sendTestChat'): void;
  (e: 'sendTestGiftAlert'): void;
}>();

const { store, applyOverlayMedia, refreshOverlayMedia } = useStore();
const { pushToast } = useToast();

const packInput = ref<HTMLInputElement | null>(null);
const mediaUploadInput = ref<HTMLInputElement | null>(null);
const uploadingMedia = ref(false);
const uploadMediaMode = ref<'pinned' | 'alert'>('pinned');
const busyMediaId = ref<string | null>(null);
const mediaEntries = computed(() => store.overlayMedia?.entries ?? []);
const soundboardPads = computed(() => store.soundboard?.sounds ?? []);
const activeTriggerId = computed(() => store.overlayMedia?.active_trigger?.id ?? null);
const unifiedMediaLayers = computed(() =>
  [...props.layers]
    .filter((l) => l.kind === 'media' && !l.media_id)
    .sort((a, b) => a.z_index - b.z_index),
);
const defaultUnifiedMediaId = computed(() => unifiedMediaLayers.value[0]?.id ?? null);

function mediaBelongsToLayer(entry: OverlayMediaEntry, layerId: string): boolean {
  const list = unifiedMediaLayers.value;
  if (entry.layer_id && list.some((l) => l.id === entry.layer_id)) {
    return entry.layer_id === layerId;
  }
  return layerId === defaultUnifiedMediaId.value;
}

function ownerLayerLabel(entry: OverlayMediaEntry): string {
  const list = unifiedMediaLayers.value;
  const matched =
    (entry.layer_id ? list.find((l) => l.id === entry.layer_id) : undefined) ?? list[0];
  return matched?.name ?? 'Medien';
}

const entriesInSelectedLayer = computed(() => {
  const layer = selectedLayer.value;
  if (!layer || layer.kind !== 'media' || layer.media_id) return mediaEntries.value;
  return mediaEntries.value.filter((entry) => mediaBelongsToLayer(entry, layer.id));
});

const entriesOutsideSelectedLayer = computed(() => {
  const layer = selectedLayer.value;
  if (!layer || layer.kind !== 'media' || layer.media_id) return [];
  return mediaEntries.value.filter((entry) => !mediaBelongsToLayer(entry, layer.id));
});

const selectedMediaEntry = computed<OverlayMediaEntry | null>(() => {
  const inLayer = entriesInSelectedLayer.value;
  const explicit = mediaEntries.value.find((e) => e.id === props.selectedMediaId);
  if (explicit) return explicit;
  return inLayer[0] ?? null;
});

const oldSingleMediaLayers = computed(() =>
  props.layers.filter((l) => l.kind === 'media' && Boolean(l.media_id) && l.media_id !== 'logo.png'),
);

const isUnifiedMediaSelected = computed(
  () => Boolean(selectedLayer.value && selectedLayer.value.kind === 'media' && !selectedLayer.value.media_id),
);

async function onMediaFileSelected(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  uploadingMedia.value = true;
  try {
    const targetLayerId = isUnifiedMediaSelected.value ? selectedLayer.value?.id : null;
    const res = await api.overlayMedia.upload(file, {
      mode: uploadMediaMode.value,
      layer_id: targetLayerId,
    });
    if (uploadMediaMode.value === 'pinned' && !res.entry.visible) {
      const shown = await api.overlayMedia.show(res.entry.id);
      applyOverlayMedia(shown.state);
    } else {
      applyOverlayMedia(res.state);
    }
    emit('update:selectedMediaId', res.entry.id);
    pushToast(`„${res.entry.name}“ hochgeladen.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    uploadingMedia.value = false;
  }
}

async function patchMediaEntry(id: string, patch: OverlayMediaPatch): Promise<void> {
  busyMediaId.value = id;
  try {
    const res = await api.overlayMedia.update(id, patch);
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
    await refreshOverlayMedia();
  } finally {
    busyMediaId.value = null;
  }
}

async function triggerMediaEntry(entry: OverlayMediaEntry): Promise<void> {
  busyMediaId.value = entry.id;
  try {
    const res =
      entry.mode === 'pinned'
        ? entry.visible
          ? await api.overlayMedia.hide(entry.id)
          : await api.overlayMedia.show(entry.id)
        : await api.overlayMedia.trigger(entry.id);
    applyOverlayMedia(res.state);
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyMediaId.value = null;
  }
}

async function deleteMediaAsset(entry: OverlayMediaEntry): Promise<void> {
  busyMediaId.value = entry.id;
  try {
    const res = await api.overlayMedia.remove(entry.id);
    applyOverlayMedia(res.state);
    if (props.selectedMediaId === entry.id) emit('update:selectedMediaId', null);
    pushToast(`„${entry.name}“ gelöscht.`, 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  } finally {
    busyMediaId.value = null;
  }
}

async function stopAllMedia(): Promise<void> {
  try {
    const res = await api.overlayMedia.stop();
    applyOverlayMedia(res.state);
    pushToast('Alle Overlay-Medien ausgeblendet.', 'success');
  } catch (error) {
    pushToast(errorMessage(error), 'error');
  }
}

async function consolidateOldMediaLayers(): Promise<void> {
  for (const layer of oldSingleMediaLayers.value) {
    if (!layer.media_id) continue;
    const entry = mediaEntries.value.find((e) => e.id === layer.media_id);
    if (entry && (!entry.visible || entry.mode !== 'pinned')) {
      try {
        const res = await api.overlayMedia.update(entry.id, { mode: 'pinned', visible: true });
        applyOverlayMedia(res.state);
      } catch {
        /* ignore missing file */
      }
    }
  }
  emit('consolidateMedia');
  pushToast('Bilder wurden in den zentralen Medien-Layer gebündelt.', 'success');
}

const selectedLayer = computed(
  () => props.layers.find((layer) => layer.id === props.selectedId) ?? null,
);

const varCategory = ref<VariableCategory | 'all'>('all');
const varQuery = ref('');
const activeTextTarget = ref<'text' | 'subtext'>('text');

const filteredVariables = computed(() => {
  const q = varQuery.value.trim().toLowerCase();
  return VARIABLES.filter((item) => {
    if (varCategory.value !== 'all' && item.category !== varCategory.value) return false;
    if (!q) return true;
    return (
      item.label.toLowerCase().includes(q) ||
      item.token.toLowerCase().includes(q) ||
      item.hint.toLowerCase().includes(q)
    );
  });
});

function insertToken(token: string): void {
  if (!selectedLayer.value) return;
  if (activeTextTarget.value === 'subtext') {
    const current = selectedLayer.value.subtext;
    selectedLayer.value.subtext = current ? `${current} ${token}` : token;
    return;
  }
  const current = selectedLayer.value.text;
  selectedLayer.value.text = current ? `${current} ${token}` : token;
}

function onPackFile(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) emit('importPack', file);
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
    <input
      ref="packInput"
      class="sr-only"
      type="file"
      accept="application/json,.json"
      @change="onPackFile"
    />
    <input
      ref="mediaUploadInput"
      class="sr-only"
      type="file"
      accept=".png,.jpg,.jpeg,.webp,.gif,.svg,image/*"
      @change="onMediaFileSelected"
    />

    <div v-if="oldSingleMediaLayers.length > 0" class="layers-migrate-bar">
      <span class="small">
        {{ oldSingleMediaLayers.length }} einzelne Bild-Ebene(n) können zu einem gemeinsamen Medien-Layer gebündelt werden.
      </span>
      <button type="button" class="btn btn-primary btn-xs" @click="consolidateOldMediaLayers">
        In Medien-Layer bündeln
      </button>
    </div>

    <div class="layers-pro-presets">
      <span class="muted small">Starter-Vorlagen:</span>
      <button
        v-for="tpl in LAYER_TEMPLATES"
        :key="tpl.id"
        type="button"
        class="chip"
        :title="tpl.description"
        @click="$emit('addTemplate', tpl.build())"
      >
        + {{ tpl.label }}
      </button>
      <div class="layers-pro-pack">
        <button type="button" class="btn btn-ghost btn-sm" @click="$emit('exportPack')">
          Pack-Export
        </button>
        <button type="button" class="btn btn-ghost btn-sm" @click="packInput?.click()">
          Pack-Import
        </button>
      </div>
    </div>

    <div v-if="layers.length === 0" class="layers-pro-empty">
      <p class="muted">
        Noch keine Pro-Ebene ausgewählt oder angelegt. Wähle oben eine Starter-Vorlage oder lege
        in der Ebenen-Übersicht eine neue Ebene an.
      </p>
    </div>

    <div v-if="(selectedIds.length > 0 || selectedLayer) && !isUnifiedMediaSelected" class="layers-align-bar">
      <span class="muted small">
        Ausrichten{{ selectedIds.length > 1 ? ` (${selectedIds.length} Ebenen)` : '' }}:
      </span>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'left')">Links</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'center_x')">Mitte X</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'right')">Rechts</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'top')">Oben</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'center_y')">Mitte Y</button>
      <button type="button" class="btn btn-ghost btn-sm" @click="$emit('alignSelected', 'bottom')">Unten</button>
    </div>

    <template v-if="selectedLayer">
      <StudioGroup
        title="Ebene & Inhalt"
        :open="groupOpen('layers', 'content', 0)"
        @update:open="$emit('setGroupOpen', 'layers', 'content', $event)"
      >
        <div class="studio-grid">
          <div class="field">
            <label for="layer-name">Ebenen-Name</label>
            <input id="layer-name" v-model="selectedLayer.name" type="text" maxlength="80" />
          </div>
          <div class="field">
            <label for="layer-kind">Typ</label>
            <select id="layer-kind" v-model="selectedLayer.kind">
              <option v-for="(label, value) in KIND_LABELS" :key="value" :value="value">
                {{ label }}
              </option>
            </select>
          </div>
          <div class="field">
            <label for="layer-visible-when">Sichtbarkeit (Bedingung)</label>
            <select id="layer-visible-when" v-model="selectedLayer.visible_when">
              <optgroup v-for="grp in VISIBILITY_GROUPS" :key="grp.label" :label="grp.label">
                <option v-for="opt in grp.options" :key="opt.value" :value="opt.value">
                  {{ opt.label }}
                </option>
              </optgroup>
            </select>
          </div>
          <div class="field">
            <label for="layer-id-ro">ID (für Automationen/API)</label>
            <input id="layer-id-ro" :value="selectedLayer.id" type="text" readonly class="mono" />
          </div>
        </div>

        <ToggleField v-model="selectedLayer.enabled" label="Ebene aktiviert" />
        <ToggleField
          v-if="!isUnifiedMediaSelected"
          v-model="selectedLayer.locked"
          label="Position auf Vorschau sperren"
        />

        <div
          v-if="
            !isUnifiedMediaSelected &&
            selectedLayer.kind !== 'earnings_hud' &&
            selectedLayer.kind !== 'music_hud' &&
            selectedLayer.kind !== 'queue_hud' &&
            selectedLayer.kind !== 'chat'
          "
          class="field"
        >
          <label for="layer-text">
            {{
              selectedLayer.kind === 'ticker'
                ? 'Ticker-Texte (eine Zeile = ein Eintrag)'
                : selectedLayer.kind === 'video_frame'
                  ? 'Rahmen-Badge oben (optional, leer = nur Rahmen)'
                  : selectedLayer.kind === 'media'
                    ? 'Bildunterschrift (optional, leer = nur Bild)'
                    : selectedLayer.kind === 'status_hud'
                      ? 'Eigenes Label (optional, leer = Live-Status-Pill)'
                      : selectedLayer.kind === 'gift_alerts'
                        ? 'Nachrichten-Vorlage (leer = Standard)'
                        : 'Haupttext / Label'
            }}
          </label>
          <textarea
            id="layer-text"
            v-model="selectedLayer.text"
            :rows="selectedLayer.kind === 'ticker' ? 5 : 2"
            maxlength="4000"
            style="resize: vertical"
            @focus="activeTextTarget = 'text'"
          ></textarea>
          <p v-if="selectedLayer.kind === 'ticker'" class="field-hint">
            Mehrere Zeilen laufen automatisch nacheinander mit Trennzeichen durch (bis 4.000 Zeichen).
          </p>
          <div class="layers-var-picker">
            <div class="layers-var-toolbar">
              <div class="layers-var-cats" role="tablist" aria-label="Variablen-Kategorien">
                <button
                  v-for="cat in VARIABLE_CATEGORIES"
                  :key="cat.id"
                  type="button"
                  class="chip"
                  :class="{ 'is-active': varCategory === cat.id }"
                  @click="varCategory = cat.id"
                >
                  {{ cat.label }}
                </button>
              </div>
              <input
                v-model="varQuery"
                type="search"
                class="layers-var-search"
                placeholder="Variable suchen…"
                aria-label="Variablen filtern"
              />
            </div>
            <div class="layers-token-bar">
              <button
                v-for="v in filteredVariables"
                :key="v.token"
                type="button"
                class="chip"
                :title="`${v.token} · ${v.hint} (Bsp: ${v.sample})`"
                @click="insertToken(v.token)"
              >
                {{ v.label }}
              </button>
              <span v-if="filteredVariables.length === 0" class="muted small">
                Keine passenden Variablen gefunden.
              </span>
            </div>
            <p class="field-hint">
              Klick fügt in <strong>{{ activeTextTarget === 'subtext' ? 'Untertext' : 'Haupttext' }}</strong> ein (Hover zeigt Token &amp; Beispiel).
            </p>
          </div>
        </div>

        <div
          v-if="
            !isUnifiedMediaSelected &&
            selectedLayer.kind !== 'status_hud' &&
            selectedLayer.kind !== 'earnings_hud' &&
            selectedLayer.kind !== 'music_hud' &&
            selectedLayer.kind !== 'queue_hud' &&
            selectedLayer.kind !== 'chat' &&
            selectedLayer.kind !== 'gift_alerts'
          "
          class="field"
        >
          <label for="layer-subtext">Untertext (optional)</label>
          <input
            id="layer-subtext"
            v-model="selectedLayer.subtext"
            type="text"
            maxlength="500"
            @focus="activeTextTarget = 'subtext'"
          />
        </div>
      </StudioGroup>

      <StudioGroup
        v-if="
          selectedLayer.kind === 'media' ||
          selectedLayer.kind === 'progress_bar' ||
          selectedLayer.kind === 'ticker' ||
          selectedLayer.kind === 'countdown' ||
          selectedLayer.kind === 'video_frame' ||
          selectedLayer.kind === 'earnings_hud' ||
          selectedLayer.kind === 'queue_hud' ||
          selectedLayer.kind === 'chat' ||
          selectedLayer.kind === 'gift_alerts'
        "
        title="Widget-Einstellungen"
        :open="groupOpen('layers', 'widget', 1)"
        @update:open="$emit('setGroupOpen', 'layers', 'widget', $event)"
      >
        <div v-if="selectedLayer.kind === 'media' && !selectedLayer.media_id" class="layers-media-panel">
          <div class="layers-media-bar">
            <select v-model="uploadMediaMode" aria-label="Standard-Modus beim Upload" style="max-width: 200px">
              <option value="pinned">Als Pinned (dauerhaft)</option>
              <option value="alert">Als Alert (One-Shot)</option>
            </select>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              :disabled="uploadingMedia"
              @click="mediaUploadInput?.click()"
            >
              {{ uploadingMedia ? 'Lädt hoch…' : '+ GIF / Bild hochladen' }}
            </button>
            <button
              v-if="mediaEntries.length > 0"
              type="button"
              class="btn btn-ghost btn-sm"
              @click="stopAllMedia"
            >
              Alle ausblenden
            </button>
          </div>

          <p v-if="entriesInSelectedLayer.length === 0" class="field-hint">
            Noch keine Medien in „{{ selectedLayer.name }}“. Lade oben ein GIF/Bild hoch oder ordne unten bestehende Medien zu.
          </p>

          <div v-if="entriesInSelectedLayer.length > 0" class="layers-media-grid" role="list" aria-label="Medien in dieser Ebene">
            <div
              v-for="entry in entriesInSelectedLayer"
              :key="entry.id"
              role="listitem"
              class="layers-media-card"
              :class="{
                'is-selected': selectedMediaEntry?.id === entry.id,
                'is-live': entry.visible || activeTriggerId === entry.id,
              }"
              @click="emit('update:selectedMediaId', entry.id)"
            >
              <img
                :src="api.overlayMedia.fileUrl(entry.id)"
                :alt="entry.name"
                class="layers-media-thumb"
              />
              <div class="layers-media-meta">
                <strong>{{ entry.name }}</strong>
                <span class="mono muted">
                  {{ entry.animated ? 'GIF' : 'IMG' }} · {{ entry.mode === 'pinned' ? 'PINNED' : `${Math.round(entry.duration_ms / 1000)}s` }}
                </span>
              </div>
              <button
                type="button"
                class="btn btn-xs"
                :class="entry.visible || activeTriggerId === entry.id ? 'btn-primary' : 'btn-secondary'"
                :disabled="busyMediaId === entry.id"
                @click.stop="triggerMediaEntry(entry)"
              >
                {{ entry.mode === 'pinned' ? (entry.visible ? 'Aus' : 'Ein') : '▶' }}
              </button>
            </div>
          </div>

          <div v-if="entriesOutsideSelectedLayer.length > 0" class="layers-media-other">
            <p class="field-hint">Weitere hochgeladene Medien (andere Ebenen):</p>
            <div class="layers-media-grid" role="list" aria-label="Weitere hochgeladene Medien">
              <div
                v-for="entry in entriesOutsideSelectedLayer"
                :key="entry.id"
                role="listitem"
                class="layers-media-card"
                :class="{ 'is-selected': selectedMediaEntry?.id === entry.id }"
                @click="emit('update:selectedMediaId', entry.id)"
              >
                <img
                  :src="api.overlayMedia.fileUrl(entry.id)"
                  :alt="entry.name"
                  class="layers-media-thumb"
                />
                <div class="layers-media-meta">
                  <strong>{{ entry.name }}</strong>
                  <span class="mono muted">{{ ownerLayerLabel(entry) }}</span>
                </div>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  :disabled="busyMediaId === entry.id"
                  title="Diesem Medien-Layer zuordnen"
                  @click.stop="patchMediaEntry(entry.id, { layer_id: selectedLayer.id })"
                >
                  → Hierher
                </button>
              </div>
            </div>
          </div>

          <div v-if="selectedMediaEntry" class="studio-grid">
              <div class="field">
                <label for="om-name">Name</label>
                <input
                  id="om-name"
                  :value="selectedMediaEntry.name"
                  type="text"
                  @change="patchMediaEntry(selectedMediaEntry.id, { name: ($event.target as HTMLInputElement).value })"
                />
              </div>
              <div v-if="unifiedMediaLayers.length > 1" class="field">
                <label for="om-layer">Medien-Ebene</label>
                <select
                  id="om-layer"
                  :value="selectedMediaEntry.layer_id && unifiedMediaLayers.some((l) => l.id === selectedMediaEntry?.layer_id) ? selectedMediaEntry.layer_id : (defaultUnifiedMediaId ?? '')"
                  @change="patchMediaEntry(selectedMediaEntry.id, { layer_id: ($event.target as HTMLSelectElement).value || null })"
                >
                  <option v-for="ml in unifiedMediaLayers" :key="ml.id" :value="ml.id">
                    {{ ml.name }}
                  </option>
                </select>
              </div>
              <div class="field">
                <label for="om-mode">Modus</label>
                <select
                  id="om-mode"
                  :value="selectedMediaEntry.mode"
                  @change="patchMediaEntry(selectedMediaEntry.id, { mode: ($event.target as HTMLSelectElement).value as 'pinned' | 'alert' })"
                >
                  <option value="pinned">Pinned (dauerhaft im Medien-Layer)</option>
                  <option value="alert">Alert (zeitlich begrenzt)</option>
                </select>
              </div>
              <div class="field">
                <label for="om-width">Breite (px)</label>
                <input
                  id="om-width"
                  :value="selectedMediaEntry.render_width"
                  type="range"
                  min="48"
                  max="1280"
                  step="8"
                  @change="patchMediaEntry(selectedMediaEntry.id, { render_width: Number(($event.target as HTMLInputElement).value) })"
                />
                <p class="field-hint mono">{{ selectedMediaEntry.render_width }} px</p>
              </div>
              <div class="field">
                <label for="om-opacity">Deckkraft (%)</label>
                <input
                  id="om-opacity"
                  :value="selectedMediaEntry.opacity"
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  @change="patchMediaEntry(selectedMediaEntry.id, { opacity: Number(($event.target as HTMLInputElement).value) })"
                />
                <p class="field-hint mono">{{ Math.round(selectedMediaEntry.opacity * 100) }} %</p>
              </div>
              <div class="field">
                <label for="om-x">Position X (%)</label>
                <input
                  id="om-x"
                  :value="selectedMediaEntry.position_x"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  @change="patchMediaEntry(selectedMediaEntry.id, { position_x: Number(($event.target as HTMLInputElement).value) })"
                />
                <p class="field-hint mono">{{ selectedMediaEntry.position_x }} %</p>
              </div>
              <div class="field">
                <label for="om-y">Position Y (%)</label>
                <input
                  id="om-y"
                  :value="selectedMediaEntry.position_y"
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  @change="patchMediaEntry(selectedMediaEntry.id, { position_y: Number(($event.target as HTMLInputElement).value) })"
                />
                <p class="field-hint mono">{{ selectedMediaEntry.position_y }} %</p>
              </div>
              <div v-if="selectedMediaEntry.mode === 'alert'" class="field">
                <label for="om-dur">Dauer (ms)</label>
                <input
                  id="om-dur"
                  :value="selectedMediaEntry.duration_ms"
                  type="number"
                  min="250"
                  max="120000"
                  step="250"
                  @change="patchMediaEntry(selectedMediaEntry.id, { duration_ms: Number(($event.target as HTMLInputElement).value) })"
                />
              </div>
              <div class="field">
                <label for="om-pad">Soundboard-Pad Kopplung</label>
                <select
                  id="om-pad"
                  :value="selectedMediaEntry.soundboard_pad_id ?? ''"
                  @change="patchMediaEntry(selectedMediaEntry.id, { soundboard_pad_id: ($event.target as HTMLSelectElement).value || null })"
                >
                  <option value="">Keine Verknüpfung</option>
                  <option v-for="pad in soundboardPads" :key="pad.id" :value="pad.id">
                    {{ pad.name }} ({{ pad.kind.toUpperCase() }})
                  </option>
                </select>
              </div>
              <div class="field" style="align-self: end">
                <button
                  type="button"
                  class="btn btn-danger btn-sm"
                  :disabled="busyMediaId === selectedMediaEntry.id"
                  @click="deleteMediaAsset(selectedMediaEntry)"
                >
                  Medium löschen
                </button>
              </div>
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'media'" class="layers-media-panel">
          <div class="studio-grid">
            <div class="field">
              <label for="layer-media-source">Bild-Quelle</label>
              <select id="layer-media-source" v-model="selectedLayer.media_id">
                <option value="">Alle gepinnten Medien (Sammel-Ebene)</option>
                <option value="logo.png">System-Logo (logo.png)</option>
                <option v-for="entry in mediaEntries" :key="entry.id" :value="entry.id">
                  {{ entry.name }} ({{ entry.animated ? 'GIF' : 'Bild' }})
                </option>
              </select>
            </div>
            <div class="field">
              <label for="layer-media-fit">Einpassung</label>
              <select id="layer-media-fit" v-model="selectedLayer.media_fit">
                <option value="contain">Einpassen (Seitenverhältnis)</option>
                <option value="cover">Ausfüllen (Cover)</option>
                <option value="fill">Strecken (Fill)</option>
              </select>
            </div>
          </div>
          <p v-if="selectedLayer.media_id === 'logo.png'" class="field-hint">
            Lädt <code class="mono">web/dist/logo.png</code> direkt über die Pro-Engine ohne Sink-Neustart.
          </p>
          <p v-else class="field-hint">
            Einzelbild-Ebene. Oben über „In Medien-Layer bündeln“ kannst du hochgeladene Medien gemeinsam verwalten.
          </p>
        </div>

        <div v-else-if="selectedLayer.kind === 'progress_bar'" class="studio-grid">
          <div class="field">
            <label for="layer-goal-source">Datenquelle</label>
            <select id="layer-goal-source" v-model="selectedLayer.goal_source">
              <option value="coins">Live Coins (Zeitraum)</option>
              <option value="net">Netto-Umsatz (EUR/USD)</option>
              <option value="session_coins">Session Coins (aktueller Stream)</option>
              <option value="gifts">Live Gifts (TokTracker)</option>
              <option value="viewers">Live Zuschauer</option>
              <option value="peak_viewers">Zuschauer-Peak (Session)</option>
              <option value="followers">Follower-Stand</option>
              <option value="chat_messages">Chat-Nachrichten (Session)</option>
              <option value="unique_chatters">Aktive Chatter (30 Min)</option>
              <option value="manual">Manueller Zähler</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-goal-target">Zielwert</label>
            <input id="layer-goal-target" v-model.number="selectedLayer.goal_target" type="number" min="1" />
          </div>
          <div v-if="selectedLayer.goal_source === 'manual'" class="field">
            <label for="layer-goal-val">Aktueller Stand</label>
            <input id="layer-goal-val" v-model.number="selectedLayer.goal_value" type="number" min="0" />
          </div>
          <div class="field">
            <label for="layer-goal-unit">Einheit</label>
            <input id="layer-goal-unit" v-model="selectedLayer.goal_unit" type="text" maxlength="32" />
          </div>
          <ToggleField v-model="selectedLayer.show_percent" label="Prozent anzeigen" />
        </div>

        <div v-else-if="selectedLayer.kind === 'ticker'" class="studio-grid">
          <div class="field">
            <label for="layer-ticker-speed">Geschwindigkeit (px/s)</label>
            <input id="layer-ticker-speed" v-model.number="selectedLayer.speed" type="number" min="10" max="800" />
          </div>
          <div class="field">
            <label for="layer-ticker-sep">Trennzeichen</label>
            <input id="layer-ticker-sep" v-model="selectedLayer.separator" type="text" maxlength="40" />
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'countdown'" class="studio-grid">
          <div class="field">
            <label for="layer-cd-mode">Timer-Modus</label>
            <select id="layer-cd-mode" v-model="selectedLayer.countdown_mode">
              <option value="duration">Countdown (Sekunden)</option>
              <option value="until">Bis Uhrzeit (HH:MM)</option>
              <option value="session_uptime">Stream-Laufzeit</option>
            </select>
          </div>
          <div v-if="selectedLayer.countdown_mode === 'duration'" class="field">
            <label for="layer-cd-sec">Dauer (Sekunden)</label>
            <input id="layer-cd-sec" v-model.number="selectedLayer.countdown_seconds" type="number" min="0" max="86400" />
          </div>
          <div v-if="selectedLayer.countdown_mode === 'until'" class="field">
            <label for="layer-cd-until">Zielzeit (HH:MM oder ISO)</label>
            <input id="layer-cd-until" v-model="selectedLayer.countdown_until" type="text" placeholder="22:00" />
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'video_frame'" class="studio-grid">
          <div class="field">
            <label for="layer-frame-style">Rahmen-Stil</label>
            <select id="layer-frame-style" v-model="selectedLayer.frame_style">
              <option value="solid">Durchgehender Rahmen</option>
              <option value="gradient">Farbverlauf (Border → Akzent)</option>
              <option value="corners">Kamera-Ecken (HUD)</option>
              <option value="double">Doppelrahmen (Border + Akzent)</option>
              <option value="neon_pulse">Neon-Röhre (Glow + Kern)</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-frame-padding">Abstand zum Bildrand (px)</label>
            <input
              id="layer-frame-padding"
              v-model.number="selectedLayer.frame_padding"
              type="number"
              min="-40"
              max="80"
            />
          </div>
          <div class="field">
            <ToggleField
              :model-value="selectedLayer.frame_follow_video !== false"
              label="Gesamtbildrand automatisch umrahmen"
              @update:model-value="selectedLayer.frame_follow_video = $event"
            />
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'earnings_hud'" class="studio-grid">
          <div class="field" style="grid-column: 1 / -1">
            <ToggleField
              :model-value="Boolean(selectedLayer.show_goal_bar)"
              label="Spendenziel-Balken im Einnahmen-HUD anzeigen"
              @update:model-value="selectedLayer.show_goal_bar = $event"
            />
          </div>
          <template v-if="selectedLayer.show_goal_bar">
            <div class="field">
              <label for="layer-ehud-goal-source">Ziel-Quelle</label>
              <select id="layer-ehud-goal-source" v-model="selectedLayer.goal_source">
                <option value="net">Netto-Umsatz (EUR/USD)</option>
                <option value="coins">Live Coins (Zeitraum)</option>
                <option value="session_coins">Session Coins</option>
                <option value="gifts">Live Gifts</option>
                <option value="viewers">Live Zuschauer</option>
                <option value="manual">Manueller Zähler</option>
              </select>
            </div>
            <div class="field">
              <label for="layer-ehud-goal-target">Zielwert</label>
              <input id="layer-ehud-goal-target" v-model.number="selectedLayer.goal_target" type="number" min="1" />
            </div>
          </template>
        </div>

        <div v-else-if="selectedLayer.kind === 'queue_hud'" class="studio-grid">
          <div class="field">
            <label for="layer-queue-max">Max. Einträge</label>
            <input
              id="layer-queue-max"
              v-model.number="selectedLayer.queue_max_entries"
              type="number"
              min="1"
              max="10"
            />
            <p class="field-hint">
              Laufender Eintrag wird mit <code class="mono">▶</code> in der Akzentfarbe hervorgehoben.
            </p>
          </div>
        </div>

        <div v-else-if="selectedLayer.kind === 'chat'" class="studio-grid">
          <div class="field">
            <label for="layer-chat-style">Darstellung</label>
            <select id="layer-chat-style" v-model="selectedLayer.chat_style">
              <option value="bubbles">Bubbles (einzelne Sprechblasen)</option>
              <option value="panel">Panel (hinterlegte Box)</option>
              <option value="minimal">Minimal (nur Text)</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-chat-max-lines">Max. Nachrichten</label>
            <input
              id="layer-chat-max-lines"
              v-model.number="selectedLayer.chat_max_lines"
              type="number"
              min="1"
              max="30"
            />
          </div>
          <div class="field" style="grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 12px">
            <ToggleField
              :model-value="Boolean(selectedLayer.chat_show_timestamps)"
              label="Zeitstempel"
              @update:model-value="selectedLayer.chat_show_timestamps = $event"
            />
            <ToggleField
              :model-value="selectedLayer.chat_show_tiers !== false"
              label="Badges / Tiers"
              @update:model-value="selectedLayer.chat_show_tiers = $event"
            />
            <ToggleField
              :model-value="Boolean(selectedLayer.chat_show_stats)"
              label="Chat-Statistik"
              @update:model-value="selectedLayer.chat_show_stats = $event"
            />
            <ToggleField
              :model-value="selectedLayer.chat_name_colors !== false"
              label="Farbige Namen"
              @update:model-value="selectedLayer.chat_name_colors = $event"
            />
          </div>
          <template v-if="chatTest">
            <div class="field">
              <label for="layer-chat-test-user">Test-Nutzername</label>
              <input id="layer-chat-test-user" v-model="chatTest.username" type="text" maxlength="64" />
            </div>
            <div class="field">
              <label for="layer-chat-test-text">Testnachricht</label>
              <div style="display: flex; gap: 6px">
                <input id="layer-chat-test-text" v-model="chatTest.text" type="text" maxlength="300" />
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  :disabled="sendingTest || !chatTest.text.trim()"
                  @click="$emit('sendTestChat')"
                >
                  {{ sendingTest ? 'Sendet…' : 'Test' }}
                </button>
              </div>
            </div>
          </template>
          <p class="field-hint" style="grid-column: 1 / -1">
            Chat-API URL &amp; Key werden global unter <strong>Einstellungen → Chat-Overlay</strong> gepflegt.
          </p>
        </div>

        <div v-else-if="selectedLayer.kind === 'gift_alerts'" class="studio-grid">
          <div class="field">
            <label for="layer-gift-min-coins">Mindest-Coins</label>
            <input
              id="layer-gift-min-coins"
              v-model.number="selectedLayer.gift_min_coins"
              type="number"
              min="1"
              max="1000000"
            />
          </div>
          <div class="field">
            <label for="layer-gift-duration">Anzeigedauer (ms)</label>
            <input
              id="layer-gift-duration"
              v-model.number="selectedLayer.gift_duration_ms"
              type="number"
              min="1000"
              max="30000"
              step="250"
            />
          </div>
          <div class="field">
            <label for="layer-gift-combo">Combo-Fenster (ms)</label>
            <input
              id="layer-gift-combo"
              v-model.number="selectedLayer.gift_combo_window_ms"
              type="number"
              min="0"
              max="15000"
              step="250"
            />
          </div>
          <div class="field">
            <label for="layer-gift-anim">Popup-Animation</label>
            <select id="layer-gift-anim" v-model="selectedLayer.gift_animation">
              <option value="slide_up">Hochgleiten</option>
              <option value="scale">Aufpoppen</option>
              <option value="fade">Einblenden</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-gift-sound">Soundboard-Effekt</label>
            <select id="layer-gift-sound" v-model="selectedLayer.gift_soundboard_sound_id">
              <option value="">Kein Sound</option>
              <option v-for="s in sounds ?? []" :key="s.id" :value="s.id">{{ s.name }}</option>
            </select>
          </div>
          <div class="field" style="display: flex; align-items: flex-end">
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              :disabled="sendingGiftTest"
              @click="$emit('sendTestGiftAlert')"
            >
              {{ sendingGiftTest ? 'Sendet…' : 'Test-Gift-Alert senden' }}
            </button>
          </div>
          <div class="field" style="grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 12px">
            <ToggleField
              :model-value="selectedLayer.gift_show_icon !== false"
              label="Gift-Icon anzeigen"
              @update:model-value="selectedLayer.gift_show_icon = $event"
            />
            <ToggleField
              :model-value="Boolean(selectedLayer.gift_match_all_streamers)"
              label="Alerts aller Streamer anzeigen"
              @update:model-value="selectedLayer.gift_match_all_streamers = $event"
            />
          </div>
          <p class="field-hint" style="grid-column: 1 / -1">
            Vorlagen-Variablen im Haupttext: <code class="mono">&#123;&#123;user&#125;&#125;</code>,
            <code class="mono">&#123;&#123;count&#125;&#125;</code>,
            <code class="mono">&#123;&#123;gift&#125;&#125;</code>,
            <code class="mono">&#123;&#123;coins&#125;&#125;</code>,
            <code class="mono">&#123;&#123;combo&#125;&#125;</code>,
            <code class="mono">&#123;&#123;streamer&#125;&#125;</code>.
          </p>
        </div>
      </StudioGroup>

      <StudioGroup
        v-if="!isUnifiedMediaSelected"
        title="Geometrie & Design"
        :open="groupOpen('layers', 'design', 2)"
        @update:open="$emit('setGroupOpen', 'layers', 'design', $event)"
      >
        <div class="studio-grid">
          <p
            v-if="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            class="field-hint"
            style="grid-column: 1 / -1; margin-top: 0"
          >
            Position &amp; Größe umrahmen automatisch den gesamten Bildrand. Für freie Positionierung oben
            „Gesamtbildrand automatisch umrahmen“ deaktivieren.
          </p>
          <div class="field">
            <label for="layer-x">X (%)</label>
            <input
              id="layer-x"
              v-model.number="selectedLayer.x"
              type="number"
              min="0"
              max="100"
              step="0.5"
              :disabled="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            />
          </div>
          <div class="field">
            <label for="layer-y">Y (%)</label>
            <input
              id="layer-y"
              v-model.number="selectedLayer.y"
              type="number"
              min="0"
              max="100"
              step="0.5"
              :disabled="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            />
          </div>
          <div class="field">
            <label for="layer-w">Breite (%)</label>
            <input
              id="layer-w"
              v-model.number="selectedLayer.width"
              type="number"
              min="2"
              max="100"
              step="0.5"
              :disabled="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            />
          </div>
          <div class="field">
            <label for="layer-h">Höhe (%)</label>
            <input
              id="layer-h"
              v-model.number="selectedLayer.height"
              type="number"
              min="2"
              max="100"
              step="0.5"
              :disabled="selectedLayer.kind === 'video_frame' && selectedLayer.frame_follow_video !== false"
            />
          </div>
          <div class="field">
            <label for="layer-opacity">Deckkraft</label>
            <input id="layer-opacity" v-model.number="selectedLayer.opacity" type="number" min="0" max="1" step="0.05" />
          </div>
          <div class="field">
            <label for="layer-radius">Eckenradius (px)</label>
            <input id="layer-radius" v-model.number="selectedLayer.style.border_radius" type="number" min="0" max="200" />
          </div>
          <div class="field">
            <label for="layer-font-size">Schriftgröße (px)</label>
            <input id="layer-font-size" v-model.number="selectedLayer.style.font_size" type="number" min="8" max="160" />
          </div>
          <div class="field">
            <label for="layer-sub-size">Untertext (px)</label>
            <input id="layer-sub-size" v-model.number="selectedLayer.style.subtext_size" type="number" min="8" max="120" />
          </div>
          <div class="field">
            <label for="layer-align">Ausrichtung</label>
            <select id="layer-align" v-model="selectedLayer.style.align">
              <option value="left">Links</option>
              <option value="center">Zentriert</option>
              <option value="right">Rechts</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-border-w">Rahmen (px)</label>
            <input id="layer-border-w" v-model.number="selectedLayer.style.border_width" type="number" min="0" max="32" />
          </div>
          <div class="field">
            <label for="layer-bg-color">Hintergrundfarbe</label>
            <ColorInput id="layer-bg-color" v-model="selectedLayer.style.bg_color" alpha />
          </div>
          <div class="field">
            <label for="layer-grad-end">Verlauf-Endfarbe</label>
            <ColorInput id="layer-grad-end" v-model="selectedLayer.style.bg_gradient_end" alpha />
          </div>
          <div class="field">
            <label for="layer-text-color">Textfarbe</label>
            <ColorInput id="layer-text-color" v-model="selectedLayer.style.text_color" alpha />
          </div>
          <div class="field">
            <label for="layer-accent-color">Akzentfarbe</label>
            <ColorInput id="layer-accent-color" v-model="selectedLayer.style.accent_color" alpha />
          </div>
          <div class="field">
            <label for="layer-border-color">Rahmenfarbe</label>
            <ColorInput id="layer-border-color" v-model="selectedLayer.style.border_color" alpha />
          </div>
          <div class="field">
            <label for="layer-glow-color">Glow-Farbe</label>
            <ColorInput id="layer-glow-color" v-model="selectedLayer.style.glow_color" alpha />
          </div>
        </div>
      </StudioGroup>

      <StudioGroup
        v-else
        title="Gesamt-Deckkraft (Medien-Layer)"
        :open="groupOpen('layers', 'design', 2)"
        @update:open="$emit('setGroupOpen', 'layers', 'design', $event)"
      >
        <div class="studio-grid">
          <div class="field">
            <label for="layer-opacity">Gesamt-Deckkraft</label>
            <input id="layer-opacity" v-model.number="selectedLayer.opacity" type="number" min="0" max="1" step="0.05" />
          </div>
        </div>
      </StudioGroup>

      <StudioGroup
        title="Animation"
        :open="groupOpen('layers', 'animation', 3)"
        @update:open="$emit('setGroupOpen', 'layers', 'animation', $event)"
      >
        <div class="studio-grid">
          <div class="field">
            <label for="layer-enter">Einblend-Effekt</label>
            <select id="layer-enter" v-model="selectedLayer.animation.enter">
              <option value="none">Keiner</option>
              <option value="fade">Einblenden (Fade)</option>
              <option value="slide_left">Von links einschieben</option>
              <option value="slide_right">Von rechts einschieben</option>
              <option value="slide_up">Von unten hochfahren</option>
              <option value="slide_down">Von oben herabfahren</option>
              <option value="scale">Aufzoomen (Scale)</option>
            </select>
          </div>
          <div class="field">
            <label for="layer-enter-ms">Dauer (ms)</label>
            <input id="layer-enter-ms" v-model.number="selectedLayer.animation.enter_ms" type="number" min="0" max="3000" step="50" />
          </div>
          <div class="field">
            <label for="layer-loop">Dauer-Animation</label>
            <select id="layer-loop" v-model="selectedLayer.animation.loop">
              <option value="none">Keine</option>
              <option value="pulse">Sanftes Pulsieren</option>
              <option value="glow">Atmender Glow</option>
            </select>
          </div>
        </div>
      </StudioGroup>
    </template>
  </div>
</template>

<style scoped>
.layers-pro-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
}

.layers-pro-add,
.layers-pro-pack,
.layers-pro-presets,
.layers-token-bar,
.layers-align-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.layers-stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 240px;
  overflow-y: auto;
}

.layers-stack-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--surface-2, var(--bg));
  cursor: pointer;
}

.layers-stack-row.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent);
}

.layers-stack-row.is-disabled {
  opacity: 0.55;
}

.layers-stack-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}

.layers-stack-meta strong {
  font-size: 0.85rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.layers-stack-actions {
  display: flex;
  align-items: center;
  gap: 2px;
}

.layers-pro-empty {
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-control, 3px);
}

.layers-migrate-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--accent);
  border-radius: var(--radius-control, 3px);
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

.layers-media-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.layers-media-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.layers-media-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
  gap: 6px;
  max-height: 220px;
  overflow-y: auto;
}

.layers-media-card {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius-control, 3px);
  background: var(--surface-2, var(--bg));
  cursor: pointer;
}

.layers-media-card.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
}

.layers-media-card.is-live {
  border-color: var(--success, #22c55e);
}

.layers-media-thumb {
  width: 36px;
  height: 36px;
  object-fit: contain;
  background: #000;
  border-radius: 2px;
  flex-shrink: 0;
}

.layers-media-meta {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  font-size: 0.78rem;
}

.layers-var-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 4px;
}

.layers-var-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.layers-var-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.layers-var-cats .chip.is-active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--text);
}

.layers-var-search {
  max-width: 170px;
  font-size: 0.78rem;
  padding: 4px 8px;
}

.layers-media-meta strong {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
