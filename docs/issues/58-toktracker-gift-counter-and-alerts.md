## Ziel

Die bestehende TokTracker-Anbindung (`EarningsMonitor` in `src/core/earnings/monitor.ts`) liefert bereits Rohwerte wie `gifts`, `gifts_sent`, `gifters`, `top_gift`, `top_gifter` und `diagnostics.gifts_received_session`, diese werden aktuell jedoch weder als vollständiger **Gift Counter** in Ebenen Pro / HUD genutzt noch für **Live-Gift-Alerts im Overlay** ausgewertet. Ziel ist ein durchgängiger TokTracker Gift Counter mit animierten, queuenden Gift-Alerts direkt in `UnifiedOverlayEngine` (`pipe:3`) – ohne `YouTubeSink`-Neustart.

## Ausgangslage

- `EarningsMonitor` pollt TokTracker-Endpunkte im konfigurierten Intervall und stellt `EarningsSnapshot` (inkl. `gifts`, `gifts_sent`, `gifters`, `coins`, `top_gift`, `top_gifter`, `session.gifts`) sowie SSE-Events (`earnings`) bereit.
- `MultiLayerRenderer` (`src/core/overlays/layer-renderer.ts`) kennt aktuell nur `{{coins}}`, `{{money}}` und `{{viewers}}` (samt `goal_source: 'manual' | 'coins' | 'viewers'`), jedoch noch keine Gift-Variablen (`{{gifts}}`, `{{gifters}}`, `{{top_gift}}`, `{{top_gifter}}`) und keine `goal_source: 'gifts'`.
- `WebcastLiveRoomClient` (`src/core/source/webcast/live-room-client.ts`) besitzt bereits ein `onGift`-Callback-Interface, das in `ChatService` noch nicht ausgewertet oder mit TokTracker-Snapshots zusammengeführt wird; es gibt noch keine Gift-Alert-Queue im Overlay.

## Umfang & Umsetzung

### 1. TokTracker Gift Counter & Delta-Erkennung (`src/core/earnings/`, `src/core/overlays/`)
- **Live-Variablen & Goal-Bindung in Ebenen Pro (`layer-renderer.ts`, `schema.ts`, `StudioLayersTab.vue`):**
  - Neue Template-Variablen: `{{gifts}}`, `{{gifts_sent}}`, `{{gifters}}`, `{{top_gift}}`, `{{top_gift_coins}}`, `{{top_gifter}}`, `{{session_gifts}}`.
  - Neue `goal_source: 'gifts'` Option für Goal-Balken (`progress_bar`), plus optionale Starter-Vorlage **„Gift Counter Pro“** im Studio.
- **Gift-Feed / Delta-Erkennung aus TokTracker:**
  - Optionale TokTracker-Gift-Event-Liste auswerten (falls vom Endpoint geliefert: `recent_gifts` / `/gifts`-Feed mit ID/Timestamp zur Deduplizierung), mit Fallback auf Snapshot-Delta-Erkennung (`gifts` / `coins` gegenüber dem vorherigen Poll, inklusive `top_gift` / `top_gifter`).
  - Optionale Zusammenführung / Echtzeit-Beschleunigung über `WebcastLiveRoomClient.onGift` (falls verbunden), während TokTracker als kanonischer Zähler für Session-/Tages-Totals dient.

### 2. Gift-Alerts im Overlay (`UnifiedOverlayEngine`, `src/core/config/schema.ts`)
- **Konfigurierbarer Alert-Layer / `overlays.gift_alerts` (bzw. Pro-Alert-Widget):**
  - Aktivierung (`enabled`), Schwellenwert (`min_coins`, z. B. erst ab 10 oder 100 Coins), Anzeigedauer (`duration_ms`), Position & Offsets, Farben/Gradient/Glow, Schriftgröße, Einblend-Animation (`fade`, `slide_up`, `scale`) und optionales Soundboard-Pad (`soundboard_sound_id`) beim Auslösen.
  - Vorlagetexte mit Platzhaltern: `{{user}}`, `{{gift}}`, `{{count}}`, `{{coins}}` (z. B. `🎁 {{user}} schickt {{count}}× {{gift}} ({{coins}} Coins)`).
- **Deterministische Alert-Queue in `UnifiedOverlayEngine` (`pipe:3`):**
  - Mehrere gleichzeitige Gifts werden sauber nacheinander in einer FIFO-Queue abgearbeitet (kein Überlappen, begrenztes Queue-Limit gegen Gift-Stürme/Spam, optionales Batching kleiner Kombo-Gifts desselben Senders innerhalb eines kurzen Zeitfensters).
  - Rendering komplett über Skia auf dem persistenten `pipe:3`-Stream – **kein `YouTubeSink`-Neustart**, voller Support für Ebenen-Reihenfolge und transparenten Overlay-Compositing-Pfad.

### 3. API, Studio-Vorschau & Test-Trigger (`src/api/`, `src/web/`)
- **Studio-UI & Test-Button:** Einstellungen im Overlay-Studio (Schwellenwert, Layout/Position, Design, verknüpfter Sound, Beispiel-Gift in `studio-preview.ts` renderbar).
- **Test-Alert-Endpunkt & Automations-Bridge:**
  - `POST /api/overlays/gift-alert/test` (mit optionalem Payload `user`, `gift`, `count`, `coins`), um Alerts ohne echtes TikTok-Gift direkt im Stream und Dashboard zu testen.
  - SSE-/EventBus-Event (`gift_alert`), auf das auch der Automations-Builder (Trigger „Gift erhalten“ mit Min-Coins-Filter) reagieren kann.

## Akzeptanzkriterien

- [ ] `MultiLayerRenderer` und `StudioLayersTab` unterstützen `{{gifts}}`, `{{gifts_sent}}`, `{{gifters}}`, `{{top_gift}}`, `{{top_gifter}}`, `{{session_gifts}}` sowie `goal_source: 'gifts'`; Ebenen Pro bietet eine „Gift Counter Pro“-Vorlage.
- [ ] `EarningsMonitor` erkennt neue TokTracker-Gifts (per Event-Feed mit Dedup oder Delta-Fallback) und emittiert strukturierte Gift-Alert-Events (inkl. Test-Event per API).
- [ ] `UnifiedOverlayEngine` rendert eingereihte Gift-Alerts animiert (inkl. Kombo-/Cooldown-Schutz) auf `fd 3`, ohne `YouTubeSink` neu zu starten; Studio-Vorschau stellt einen Beispiel-Gift-Alert dar.
- [ ] Optionaler Soundboard-Trigger und Automations-Trigger für eingegangene Gifts funktionieren ohne Fehler und blockieren weder Overlay-Canvas noch Audio-Mix.
- [ ] `npm run check`, `npm run build`, OpenAPI-Spec (`docs/openapi.json`) sowie Unit-Tests für Delta-Erkennung, Queue/Dedup, Alert-Rendering und API-Test-Endpunkt sind grün.
