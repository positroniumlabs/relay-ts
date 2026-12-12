## Ziel

Den bestehenden **AutoLive-Modus** (`preferred_auto_mode: 'off' | 'idle_only' | 'takeover'`) deutlich **konfigurierbarer** machen:

1. **Robusteres, einstellbares automatisches Starten und Stoppen** des YouTube-Streams (Zeitfenster, Cooldowns, Retries, Verzögerungen, Erwartungskanal-Handling).
2. Einen neuen **Assist-Modus** für aktive, selbst gesteuerte Streams: RELAY greift assistierend ein (Metadaten, Titel/Thumbnail, Broadcast-Handling, Statusfeedback), übernimmt aber **nicht** die Kontrolle über Start/Stop.
3. Der klassische AutoLive-Modus bleibt als **Fallback** erhalten – für den Fall, dass selbst nicht gestartet werden kann (z. B. offline, keine Hand am Cockpit).

## Ist-Zustand & Lücken

- **Modi (`src/core/config/schema.ts`, `resolveAutoLiveMode()`):** Aktuell nur `off`, `idle_only`, `takeover` – es gibt keinen Modus für „ich streame selbst, RELAY soll nur assistieren“.
- **Auto-Start/Stop (`src/core/youtube/automation.ts`):**
  - `pickBroadcastToStart()` nutzt ein hartes `DEFAULT_START_WINDOW_MS` von 30 Minuten – **nicht konfigurierbar**.
  - Keine konfigurierbare Verzögerung/Cooldown zwischen online- Erkennung des Streamers und Broadcast-Start bzw. zwischen Stream-Ende und `complete`-Übergang.
  - Keine Retry-/Backoff-Strategie, wenn YouTube-Transition-API-Aufrufe fehlschlagen.
  - `auto_start`/`auto_stop` sind reine Booleans – keine differenzierte Steuerung (z. B. „nur auto-stop bei langem Leerlauf“, „auto-start nur in Zeitfenster“).
- **UI (`src/web/src/composables/useAutoLive.ts`, `YouTubeAutoLiveTab`):** Badge zeigt nur AUS/TEILWEISE/IDLE/TAKEOVER – kein Platz für einen Assist-Zustand, keine Feinsteuerung der Start/Stop-Parameter.
- **Status/Feedback:** Auto-gestartete und -gestoppte Übergänge sind im Cockpit schlecht nachvollziehbar; bei laufendem Eigenstream fehlt jede Form von Assist-Anzeige.

## Geplante Architektur & Bausteine

### 1. Konfigurierbares Auto-Start/Stop (`src/core/youtube/automation.ts`, `schema.ts`)

- **Neue Settings (unter `youtube.automation`):**
  - `auto_start_window_minutes` (ersetzt hardcodiertes 30-Min-Fenster),
  - `auto_start_delay_seconds` (Wartezeit nach Streamer-online, gegen Flapping),
  - `auto_stop_delay_seconds` / `auto_stop_idle_minutes` (Cooldown vor `complete`, z. B. gegen kurze Verbindungsabbrüche),
  - `auto_transition_retries` + `auto_transition_backoff_seconds` (Retry bei YouTube-API-Fehlern),
  - Zeitfenster-Regel (z. B. „auto-start nur zwischen 18:00–23:00 Uhr“) analog zum Scheduler.
- **Modus-Verfeinerung:** `auto_start`/`auto_stop` von Booleans zu enums erweitern (z. B. `auto_start: 'off' | 'always' | 'window_only'`), rückwärtskompatibel über Schema-Defaults.
- **Observability:** Strukturierte Logs + Cockpit-Historie für jeden Auto-Übergang (Broadcast-ID, Grund, gewählte Verzögerung, Retry-Versuche).

### 2. Assist-Modus (neu, neben `idle_only`/`takeover`)

- **Neuer `preferred_auto_mode: 'assist'`:** RELAY erkennt, dass der bevorzugte Streamer aktiv selbst streamt, und **assisting** statt übernehmend:
  - Broadcast-Metadaten aktuell halten (Titel, Thumbnail, Zeitstempel) via bestehender `metadata_update_mode`-Logik,
  - Broadcast-Status sanft begleiten (Erinnerung/Warnung bei „testing“ ohne Transition, Vorschlag „Jetzt live gehen“),
  - kein automatisches Starten/Stoppen, kein Takeover, kein Umschalten auf andere Quellen.
- **Klare Grenzen:** Assist greift nur, wenn der präferierte Streamer live ist; sonst gilt weiterhin AutoLive (`idle_only`/`takeover`) als Fallback.
- **Kombinierbar:** `assist` als sanftere Variante konfigurierbar, z. B. „assist + takeover, wenn Streamer länger als X Minuten offline“.

### 3. UI & Cockpit

- **`YouTubeAutoLiveTab`:** Modus-Auswahl um `assist` erweitert, plus neue Konfigurationssektion für Start/Stop-Parameter (Fenster, Delays, Retries) mit sinnvollen Defaults und Hilfetexten.
- **Badge/HUD (`useAutoLive`, `autolive_hud`-Overlay):** Neuer Zustand `ASSIST` mit eigenen Overlay-Variablen (`{{auto_live_mode}}`, ggf. `{{assist_active}}`) und Bedingung `auto_live_enabled`.
- **Dashboard:** Toast/Event-Kanal für Auto-Übergänge („AutoLive hat Broadcast X gestartet“, „Assist: Titel aktualisiert“), nachvollziehbar in der Verlaufsliste.

### 4. API & OpenAPI

- Neue Settings-Felder im `/api/settings`-Schema inkl. `openapi.json` und API-Typen (`src/web/src/api/types.ts`).
- Optional `GET /api/youtube/automation/state` (aktuelle Modus, aktive Delays/Cooldowns, letzte Auto-Transition) für Cockpit und MCP.

## Leitplanken

- **Rückwärtskompatibel:** Bestehende Settings (`auto_switch_preferred`, `auto_start`, `auto_stop`) behalten ihre Bedeutung; neue Felder sind optional mit heutigem Verhalten als Default.
- **AutoLive bleibt Fallback:** Der Vollauto-Modus wird nicht abgeschwächt – er bleibt für Szenarien, in denen selbst nicht gestartet werden kann, vollständig funktionsfähig.
- **Kein unbeabsichtigtes Stoppen:** Jede auto-stop-Logik respektiert Cooldowns, um laufende Streams nicht durch Verbindungsprobleme oder kurze Pausen versehentlich zu beenden.
- **YouTube-API-Fehlertoleranz:** Alle Transition-Pfade mit Retry/Backoff und klarer Fehlermeldung im Cockpit.

## Abgrenzung

- Kein KI-Agent (siehe geschlossenes Issue #113 AUTOPILOT).
- Kein Programm-Planer/Filler-Handling (siehe Issue #114) – Assist wirkt nur auf den aktuellen, aktiven Stream des präferierten Streamers.
