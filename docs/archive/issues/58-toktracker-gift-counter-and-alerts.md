## Ziel

Die bestehende TokTracker-Anbindung (`https://positronium.dev/track/api/public/overview`) liefert bereits neben den Streamer-Statistiken auch ein `recent_gifts`-Array mit den neuesten 50 Live-Geschenken inklusive `streamer_username` und Gift-Metadaten. Aktuell wertet `EarningsMonitor` (`src/core/earnings/monitor.ts`) jedoch nur `streamers[]` im langen Einnahmen-Intervall (`interval`, Standard 300 s) aus und ignoriert `recent_gifts` vollständig. Ziel ist ein schneller **Gift Counter** für Ebenen Pro / HUD sowie direkte **Gift-Alerts im Overlay** (und optional Soundboard/Automationen) – komplett über `UnifiedOverlayEngine` (`pipe:3`) ohne `YouTubeSink`-Neustart.

## Verifiziertes TokTracker-API-Schema (`GET /api/public/overview`)

- **`streamers[]`** liefert pro Streamer (`username`, `display_name`):
  - `total_coins`, `gift_events_count`, `total_gifts_sent`, `unique_gifters`
  - `top_gift` (`gift_name`, `coins`, `count`), `top_gifter` (`sender_username`, `sender_nickname`, `coins`)
- **`recent_gifts[]`** liefert chronologisch die aktuellsten Gift-Events mit direkter Streamer-Zuordnung:
  - Identifikation & Dedup: `id`, `event_uid`, `group_id`, `created_at`
  - Streamer-Match: `streamer_id`, `streamer_username`, `streamer_display_name`
  - Sender & Gift: `sender_username`, `sender_nickname`, `is_super_fan`, `gift_id`, `gift_name`, `gift_icon_url`, `diamond_count`, `repeat_count`, `combo_count`, `total_coins`
- *(Hinweis: `/api/live` liefert zusätzlich Live-Status & Zuschauerzahlen je Streamer; `/api/chat-logs` bereits den Chat-Feed.)*

## Umfang & Umsetzung

### 1. Schneller TokTracker Gift-Feed-Poller & Streamer-Zuordnung (`src/core/earnings/`)
- **Separates Gift-Alert-Poll-Intervall (z. B. 3–5 s, konfigurierbar):**
  - Unabhängig vom langsamen Einnahmen-/Verlaufs-Intervall (`300 s`), solange ein Streamer aktiv live ist und Gift-Alerts oder ein aktiver Gift-Counter-Layer genutzt werden.
  - Nutzt standardmäßig `earnings.gift_source_url` oder fällt direkt auf `earnings.source_url` (`/api/public/overview`) plus bestehenden `earnings.api_key` (`x-api-key`) zurück.
- **Watermark, Dedup & Kombo-Handling:**
  - Beim Start bzw. Streamer-Wechsel wird das höchste vorhandene `id`/`event_uid` als Startmarke gemerkt, damit bereits vergangene Gifts aus `recent_gifts` nicht erneut als Alerts abgespielt werden.
  - Deduplizierung per `event_uid`/`id`, Aktualisierung bei steigendem `combo_count`/`repeat_count` über `group_id` und direkte Zuordnung über `streamer_username` gegen den laufenden Streamer (`activeStreamer.tiktok`, normalisiert ohne `@`, case-insensitive).
  - Jedes neue Gift aktualisiert zudem sofort die lokalen Counter-Werte (`gifts`, `gifts_sent`, `coins`) im aktuellen `EarningsSnapshot`.

### 2. Gift Counter in Ebenen Pro & Skia-Gift-Alerts (`src/core/overlays/`, `src/core/config/schema.ts`)
- **Ebenen Pro Variablen & Goal:**
  - Neue Template-Variablen in `MultiLayerRenderer`: `{{gifts}}`, `{{gifts_sent}}`, `{{gifters}}`, `{{top_gift}}`, `{{top_gift_coins}}`, `{{top_gifter}}`, `{{session_gifts}}`.
  - Neue `goal_source: 'gifts'` Option für Ziel-Balken (`progress_bar`) + Starter-Vorlage **„Gift Counter Pro“** in `StudioLayersTab.vue`.
- **Gift-Alerts in `UnifiedOverlayEngine` (`pipe:3`):**
  - Neuer Konfigurationsblock `overlays.gift_alerts` (`enabled`, `poll_interval_seconds`, `min_coins`, `duration_ms`, `combo_window_ms`, Position & Offsets, Farben/Border/Glow, Schriftgröße, Einblend-Animation `fade` / `slide_up` / `scale`, Template z. B. `🎁 {{user}} schickt {{count}}× {{gift}} ({{coins}} Coins)` + optionales Gift-Icon über `gift_icon_url`).
  - Deterministische FIFO-Alert-Queue direkt im persistenten `pipe:3`-Canvas – **ohne `YouTubeSink`-Neustart**; optionale Kopplung an ein Soundboard-SFX-Pad (`soundboard_sound_id`) beim Auslösen.

### 3. API, Studio-Vorschau & Automationen (`src/api/`, `src/web/`)
- **Overlay-Studio & Einstellungen:** Gift-Alert-Einstellungen im Studio (inkl. Beispiel-Gift in `studio-preview.ts`) sowie optionales Gift-Feed-Intervall / `gift_source_url` in den Einnahmen-Einstellungen.
- **Test-Alert-Endpunkt & EventBus:**
  - `POST /api/overlays/gift-alert/test` (mit optionalem Payload `streamer`, `user`, `gift`, `count`, `coins`), um Styling, Animation, Soundboard-SFX und Queue direkt live zu testen.
  - EventBus-/SSE-Event (`gift_alert`) sowie Trigger „TokTracker Gift erhalten“ im Automations-Builder (inkl. Streamer- & `min_coins`-Filter).

## Akzeptanzkriterien

- [ ] `EarningsMonitor` (bzw. ein dedizierter schneller Gift-Poller) wertet `recent_gifts` aus `/api/public/overview` (oder konfigurierter `gift_source_url`) alle paar Sekunden aus, setzt beim Start eine Watermark, dedupliziert über `id`/`event_uid`/`group_id` und ordnet Events per `streamer_username` dem aktiven Streamer zu.
- [ ] `MultiLayerRenderer` (`{{gifts}}`, `{{gifts_sent}}`, `{{gifters}}`, `{{top_gift}}`, `{{top_gifter}}`, `{{session_gifts}}`, `goal_source: 'gifts'`) und die „Gift Counter Pro“-Vorlage aktualisieren den Gift-Zähler direkt bei jedem neuen Gift.
- [ ] `UnifiedOverlayEngine` rendert eingereihte Gift-Alerts animiert (inkl. `min_coins`-Filter, Kombo-Aggregation, optionalem `gift_icon_url` und FIFO-Queue) auf `fd 3` **ohne `YouTubeSink`-Neustart**; `POST /api/overlays/gift-alert/test` und Studio-Vorschau funktionieren.
- [ ] Optionaler Soundboard-SFX-Trigger und Automations-Trigger „Gift erhalten“ sind fehlertolerant integriert.
- [ ] `npm run check`, `npm run build`, OpenAPI-Spec (`docs/openapi.json`) und Unit-Tests für `recent_gifts`-Parsing, Watermark/Dedup, Streamer-Matching, Kombo-/Queue-Logik, Renderer und API-Test-Endpunkt sind grün.
