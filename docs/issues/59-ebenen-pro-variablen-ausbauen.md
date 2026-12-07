## Ziel

`MultiLayerRenderer` (`src/core/overlays/layer-renderer.ts`) löst in Ebenen Pro aktuell nur 23 Platzhalter auf (`streamer`, `tiktok`, `title`, `viewers`, `coins`, `money`, `gifts`, `gifts_sent`, `gifters`, `session_gifts`, `top_gift`, `top_gift_coins`, `top_gifter`, `queue_current`, `queue_next`, `music`, `time`, `date`, `state`, `countdown`, `goal_value`, `goal_target`, `goal_percent`), von denen drei Goal-Tokens (`goal_value`, `goal_target`, `goal_percent`) im UI (`StudioLayersTab.vue`) nicht einmal als einfügbare Chips auftauchen.

Gleichzeitig hält RELAY bereits zahlreiche weitere Live-Daten in `StatusSnapshot`, `EarningsSnapshot`, `ChatAnalyticsSnapshot`, `PlaybackService`, `QueueSnapshot`, `SoundboardEngine` und `Supervisor` vor. Ziel dieses Issues ist es, diese Variablen strukturiert in `LayerRenderContext` und `UnifiedOverlayEngine` zu exponieren, fehlende Goal-Quellen zu ergänzen und das Variablen-UI in Ebenen Pro übersichtlich (kategorisiert + mit Live-/Beispiel-Vorschau) auszubauen.

## Ist-Zustand vs. Lücken

- **Renderer (`src/core/overlays/layer-renderer.ts`):** `resolveLayerTemplates()` hat Zugriff auf `streamer`, `title`, `viewers`, `earnings`, `earningsCard`, `queue`, `music`, `streamState`, `sessionStartedAtMs` und `nowMs`. Es fehlen Felder für Session-Uptime/Technik, Chat-Analytics, erweiterte TokTracker-/Session-Metriken, vollständige Regie-/Medien-Infos sowie letztes Gift.
- **Runtime-Bridge (`src/core/supervisor/overlay-runtime.ts` & `src/core/overlays/unified-overlay-engine.ts`):** `ChatAnalytics` (`analytics.snapshot()`), `QueueSnapshot`, `StatusSnapshot`-Metriken (FPS, Bitrate, Delay, Reconnects, Recording, Szene, Playlist) und das letzte eingegangene `GiftAlertEvent` werden noch nicht an `UnifiedOverlayEngine` / `LayerRenderContext` durchgereicht.
- **Studio-UI (`src/web/src/components/studio/StudioLayersTab.vue`):** Flaches `VARIABLES`-Array ohne Kategorien, fehlende `goal_*`-Chips und nur statische Kurznamen ohne Beschreibung/Beispielwert.

## Umfang & Umsetzung

### 1. `LayerRenderContext` & `resolveLayerTemplates()` erweitern (`src/core/overlays/layer-renderer.ts`)

Folgende neue Template-Variablen sollen sauber mit Studio-Beispielwerten (`ctx.sample === true`) und sicheren Fallbacks (`–` bzw. `0`) aufgelöst werden:

- **Stream, Session & Steuerung:**
  - `{{uptime}}` – laufende Stream-/Session-Dauer (`MM:SS` bzw. `H:MM:SS`) unabhängig vom `countdown_mode`
  - `{{scene}}` – Name der aktiven Overlay-Szene (`active_scene_name`)
  - `{{playlist}}` – Name der aktiven Playlist
  - `{{playlist_pos}}` – aktuelle Position in der Playlist (z. B. `2/8`)
  - `{{reconnects}}` – Anzahl Quell-Reconnects in dieser Session
  - `{{version}}` – RELAY-Version (z. B. `0.55.1`)
- **Einnahmen, TokTracker-Session & Gift-Feed:**
  - `{{followers}}` – aktuelle Follower-Zahl des Streamers (`earnings.followers`)
  - `{{peak_viewers}}` – Zuschauer-Peak der Session (`session.peak_viewers` / `diagnostics.peak_viewers`)
  - `{{session_coins}}` – Coins der laufenden TikTok-Session (`session.coins`) im Unterschied zu Perioden-`{{coins}}`
  - `{{top_gift_count}}` – Anzahl des Top-Gifts (`top_gift.count`)
  - `{{money_gross}}` – Bruttoumsatz formatiert analog zu `{{money}}`
  - `{{currency}}` – Währungskürzel (`EUR` / `USD`)
  - `{{earnings_period}}` – Zeitraum-Label (`Heute`, `Letzte 24 h`, …)
  - `{{coins_delta}}` – Coin-Zuwachs aus dem Verlauf (`delta.coins`)
  - `{{last_gift}}` / `{{last_gift_user}}` – zuletzt eingelaufenes Geschenk (`count× Gift`) und Absender aus dem Gift-Feed
- **Chat & Community (`ChatAnalyticsSnapshot` + `ChatService`):**
  - `{{chat_messages}}` – empfangene Chat-Nachrichten in dieser Session
  - `{{chat_rate}}` – aktuelle Nachrichten pro Minute (`messages_per_minute`)
  - `{{chat_peak_rate}}` – Spitzenrate pro Minute (`peak_per_minute`)
  - `{{unique_chatters}}` – eindeutige Chatter im 30-Min-Rollfenster
  - `{{top_chatter}}` – aktivster Chatter (`username (count)`)
- **Regie-Queue, lokale Medien & Audio:**
  - `{{queue}}` – kompakte Vorschau der Regie-Queue analog zu `{queue}` im Einnahmen-Overlay (laufend + nächste Einträge)
  - `{{queue_count}}` / `{{queue_index}}` – Gesamtlänge und 1-basierter Index der Regie-Queue
  - `{{media_name}}` – Titel/Dateiname des aktuell laufenden lokalen Videos (`data/media/`)
  - `{{media_remaining}}` / `{{media_duration}}` – Restzeit bzw. Gesamtdauer des laufenden Videos
  - `{{soundboard_sfx}}` – aktuell abgespieltes SFX-Pad (falls aktiv, sonst `–`)
- **Technik & Aufnahme (optional für Status-Banner/HUDs):**
  - `{{fps}}` – aktuelle Sink-Framerate
  - `{{bitrate}}` / `{{source_bitrate}}` – Sink- bzw. Quell-Bitrate in kbit/s
  - `{{resolution}}` – Ausgabeauflösung (z. B. `1920x1080`)
  - `{{delay_seconds}}` – konfigurierter/aktueller Delay-Buffer in Sekunden
  - `{{recording_status}}` – `REC` bei aktiver Aufnahme, sonst `–`

### 2. Neue `goal_source`-Optionen & Sichtbarkeits-/Schema-Integration (`src/core/config/schema.ts`, `src/core/overlays/layer-renderer.ts`)
- `OverlayLayerGoalSourceSchema` um `followers`, `session_coins`, `peak_viewers`, `chat_messages` und `unique_chatters` erweitern (inkl. passender `resolveGoalMetrics()`-Berechnung).
- Prüfen, ob bestehende Text-/Ticker-Layer ohne unnötiges Redraw performant bleiben (`layerCacheKey` / Snapshot-Signaturen in `UnifiedOverlayEngine` nur bei geänderten verwendeten Tokens invalidieren oder auf bewährten 1-s-/Event-Zyklus begrenzen).

### 3. Live-Datenbindung in `OverlayRuntime` & `Supervisor` (`src/core/supervisor/`, `src/core/overlays/unified-overlay-engine.ts`)
- `OverlayRuntime` speist `UnifiedOverlayEngine` (und `studioPreviewPng`) mit den fehlenden Live-Werten (`chatAnalytics`, `chatCount`, `lastGift`, aktive Medien-Position/Dauer, Playlist/Szene, Soundboard-SFX, kompakte Stream-/Sink-Telemetrie), ohne häufiges Neulayout oder `YouTubeSink`-Neustarts auszulösen.
- `StudioLayersTab.vue`:
  - Bereits unterstützte Tokens `{{goal_value}}`, `{{goal_target}}`, `{{goal_percent}}` sowie alle neuen Variablen in `VARIABLES` aufnehmen.
  - Variablen-Picker in **kategorisierte Gruppen** (*Stream*, *Einnahmen & Gifts*, *Chat*, *Regie & Medien*, *Technik & Goal*) mit optionalem Filter-/Suchfeld und Tooltip (`Beschreibung + Beispielwert`) umbauen, damit > 40 Tokens kompakt bedienbar bleiben.
  - Optionale **Variablen-Referenz-Hilfe** / Beispiel-Vorlage aktualisieren.

### 4. API & Dokumentation
- OpenAPI-Schema (`docs/openapi.json`) aktualisieren, falls neue `goal_source`-Enums im Schema landen (`npm run openapi:generate`).

## Akzeptanzkriterien

- [ ] `resolveLayerTemplates()` unterstützt alle definierten neuen Platzhalter inklusive Studio-Beispielwerten (`sample: true`) und konsistenten Fallbacks (`–`).
- [ ] `OverlayRuntime` und `UnifiedOverlayEngine` liefern Live-Daten für Chat-Analytics, Regie/Medien, aktive Szene/Playlist, letztes Gift, Session-Uptime und Stream-Telemetrie effizient und ohne `YouTubeSink`-Neustart an den Renderer.
- [ ] `OverlayLayerGoalSourceSchema` und `resolveGoalMetrics()` unterstützen die neuen Goal-Quellen (`followers`, `session_coins`, `peak_viewers`, `chat_messages`, `unique_chatters`).
- [ ] `StudioLayersTab.vue` zeigt alle verfügbaren Variablen (inkl. `{{goal_value}}`, `{{goal_target}}`, `{{goal_percent}}`) übersichtlich gruppiert mit Such-/Filterfunktion und Tooltips an; Auswahl fügt den Token wie gewohnt ins aktive Text-/Subtext-/Ticker-Feld ein.
- [ ] `npm run openapi:generate`, `npm run check` (Typecheck, Vue-Typecheck, Lint, Vitest mit neuen Tests für `resolveLayerTemplates`, `resolveGoalMetrics` und Engine-Binding) und `npm run build` sind grün.
