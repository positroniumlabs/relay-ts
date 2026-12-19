## Ziel

Ein vollwertiger **TV-Programm-Planer** mit visueller Sendeplan-GUI, ausgebauter **IF-Condition-Automation** und konfigurierbaren **Pausenüberbrückern (Videos, Musikbett/Soundboard, Screens & Szenen)** – damit RELAY wie ein echter TV-Sender nach einem 24/7-Tages-/Wochenprogramm läuft, Ausfälle oder Sendepausen nahtlos mit Trailern/Musik/Programmvorschau überbrückt und automatisch wieder ins Live-Programm zurückkehrt.

## Ist-Zustand & Lücken

- **Einfacher Zeitplan (`src/core/scheduler/scheduler.ts`, `SchedulesView.vue`, `data/schedules.json`):**
  - Unterstützt aktuell nur isolierte Start-Trigger (`HH:MM` + Wochentage → `start_streamer`, `start_playlist`, `start_queue`, `start_screen`, `stop`, `playback`).
  - Es fehlen Sendungs-Slots mit **Start- und Endzeit**, Konflikt-/Lücken-Erkennung, **Wochenprogramm-Ansicht (EPG-Timeline)**, Fallback-Regeln pro Sendung und automatische **Pausenüberbrücker** zwischen oder während Sendungen.
- **Automations-Engine (`src/core/automations/automation-engine.ts`, `types.ts`, `AutomationsView.vue`):**
  - `flow_condition` kennt bislang nur `state`, `active_streamer` und `sink_running` – es fehlen Bedingungen für Online-Status einzelner Streamer (`streamer_online`), Zeitfenster (`time_range`), Pausendauer, Zuschauerzahl, aktiver Programm-Slot sowie `AND`/`OR`-Verknüpfungen.
  - Es fehlen **Soundboard-Actions** (`action_soundboard_play` / `action_soundboard_stop` für Musikbett & Jingles über `pipe:5`) sowie gezielte **Filler-/Überbrückungs-Actions** (lokale Videos aus `data/media/` mit automatischer Rückkehr zum Live-Streamer).
- **Overlays & Cockpit (`OverlayRuntime`, `DashboardView.vue`):**
  - Es gibt noch keine TV-Programm-Variablen (`{{program_current}}`, `{{program_next}}`, `{{program_next_time}}`) für Bauchbinden, Top-Banner oder Pausenscreens („Gleich um 20:00 Uhr…“).

## Geplante Architektur & Bausteine

### 1. TV-Programm-Planer & Sendeplan-Engine (`src/core/program/` / `data/program-plan.json`)
- **Programm-Slots (Sendungen):**
  - Jeder Slot definiert `id`, `name`, `enabled`, `days` (oder Datum), `start_time` (`HH:MM`), `end_time` (`HH:MM`, inkl. Mitternachts-Übergang), `timezone`, `color`/Kategorie sowie optional eine **Overlay-Szene** für die Sendung.
  - **Programm-Quelle:** Konfigurierbarer Streamer, Streamer-Gruppe/Prioritätsliste, Playlist, Regie-Queue, RTMP-Ingest oder lokales Video (`file:` aus `data/media/`).
  - **Pro-Slot IF-Conditions & Fallback-Kette:** Bedingte Auswertung beim Slot-Start und laufend während des Slots (z. B. *„Wenn Haupt-Streamer offline → Alternativ-Streamer nach Priorität → sonst Pausenüberbrücker“*).
  - **Programm-Vorlagen:** Wiederverwendbare Tages-/Wochen-Schemata (z. B. *Werktags*, *Wochenende*, *Special-Event*).
- **Pausenüberbrücker (Filler- & Intermission-Engine):**
  - Greift automatisch bei **Lücken zwischen Slots** (z. B. 19:50–20:00), während der **Wartezeit auf einen offline gemeldeten Streamer** oder bei **Störungen**:
    - **Video-Filler:** Einzelnes Video, zufälliges/rotiertes Clip-Karussell oder Filler-Playlist aus `data/media/` (mit optionalem Countdown bis zur nächsten Sendung).
    - **Musik & Jingles (`SoundboardEngine`):** Automatisches Einspielen eines Musikbetts oder Übergangs-Jingles über `pipe:5` (z. B. kombiniert mit Pausenscreen/Programmtafel) und sauberes Stoppen/Ausblenden, sobald das reguläre Programm übernimmt.
    - **Pausen-Overlay & Szene:** Optionaler Szenenwechsel für Werbe-/Sendepausen.
- **Overlay- & EPG-Variablen:** Exposition von `{{program_current}}`, `{{program_next}}`, `{{program_next_time}}` und `{{program_filler_active}}` in Ebenen Pro und im Pausenscreen.

### 2. Ausbau der `AutomationEngine` (`src/core/automations/`)
- **Erweiterte `flow_condition` (IF-Conditions):**
  - Neue Prüffelder: `streamer_online` (live auf TikTok?), `any_preferred_online`, `time_range` (`HH:MM–HH:MM` + Wochentage), `pause_duration_seconds`, `stream_uptime_seconds`, `queue_length`, `viewers_count`, `active_program_slot`, `soundboard_music_playing`.
  - Kombinierbare Regelgruppen (`AND` / `OR`) mit klaren `true`/`false`-Ports (IF → THEN → ELSE).
- **Neue Trigger & Actions:**
  - Trigger: `trigger_program_slot` (`slot_started`, `slot_ending_soon`, `slot_gap`, `filler_started`) und `trigger_pause_duration` (Pause dauert länger als X Sekunden).
  - Actions:
    - `action_soundboard_play` / `action_soundboard_stop` (Musikbett/SFX starten oder stoppen, inkl. Ziel `music`/`sfx`),
    - `action_play_filler` (Überbrückungs-Video/`file:` oder Filler-Playlist starten, optional mit automatischem Rücksprung, sobald der Ziel-Streamer online geht),
    - `action_program_control` (aktuellen Slot überspringen, nächsten vorziehen, Planer pausieren/fortsetzen).
- **Neue Workflow-Presets (`node-catalog.ts`):** Vorlagen für *„Wenn Streamer offline → Trailer-Video + Musik → bei Comeback zurück“* und *„Sendungspause mit Soundboard-Musik & Countdown“*.

### 3. Visuelle TV-Programm-Planer-GUI (`ProgramView.vue` / Ausbau `SchedulesView.vue`)
- **Tages- & Wochen-Timeline (EPG-Ansicht):**
  - Visuelles Zeitraster (00:00–24:00 Uhr, Mo–So) mit farbigen Sendungsblöcken, sichtbaren Lücken (mit Kennzeichnung, ob Pausenüberbrücker oder Idle greift) und Konfliktwarnung bei Überlappungen.
  - Schnelles Anlegen, Verschieben/Bearbeiten, Aktivieren/Deaktivieren und Kopieren auf andere Wochentage.
- **Visueller Slot- & IF-Condition-Editor:**
  - **Programm-Quelle:** Auswahl von Streamer, Gruppe, Playlist oder Video.
  - **„Wenn / Dann / Sonst“-Regelbuilder:** Klickbare Bedingungen (z. B. *„Wenn Streamer X offline“*, *„Wenn Uhrzeit zwischen 18:00 und 22:00“*) und Fallback-Kette ohne manuelles Node-Verdrahten.
  - **Pausenüberbrücker-Konfigurator:** Direkte Auswahl von Überbrückungs-Videos (`data/media/`), Musik-Tracks aus dem Soundboard (`data/sounds/`), Overlay-Szene und Hinweistext.
- **Live-„On-Air Programm“-Status & Cockpit-Integration (`DashboardView.vue`):**
  - Anzeige der aktuell aktiven Sendung (mit Restlaufzeit/Fortschritt), der nächsten geplanten Sendung und eines aktiven Filler-Badges, plus 1-Klick-Steuerung (*„Planer aktiv/pausiert“*, *„Filler sofort einspielen“*, *„Zum nächsten Programmpunkt“*).

### 4. API, OpenAPI & MCP
- **REST-API (`/api/program/*`):** CRUD für Slots und Tages-/Wochen-Vorlagen, `GET /api/program/state` (aktueller Slot, nächster Slot, aktiver Filler), `POST /api/program/override` (vorziehen/überspringen/pausieren), `POST /api/program/evaluate` (Dry-Run für beliebige Uhrzeit/Bedingung) + SSE-Event `program`.
- **MCP-Tools (`src/core/mcp/tool-registry.ts`):** `relay_program_status`, `relay_program_upsert_slot`, `relay_program_control` für Agenten/Automation.

## Leitplanken

- **Nahtlose Übergänge ohne RTMP-Abbruch:** Wechsel zwischen Live-Streamer, Video-Pausenüberbrückern, Pausenscreen und Musikbett (`pipe:5`) laufen vollständig innerhalb von `CompositorEngine`, `SoundboardEngine` und `YouTubeSink`, ohne YouTube RTMP neu zu verbinden.
- **Saubere Rückkehr aus Fillern:** Sobald ein Pausenüberbrücker-Video oder Musikbett läuft, werden beim Übernehmen durch den Hauptstreamer Musik/Filler sauber gestoppt, sodass keine Doppel-Audio-Überlagerung entsteht.
- **Manuelle Regie hat Vorrang:** Manuelles Eingreifen im Cockpit (z. B. `HOLD`, manuelles Starten eines Streamers/Queue-Eintrags) wird respektiert und pausiert automatische Slot-Wechsel konfigurierbar (z. B. bis zum nächsten Slot oder bis zur manuellen Freigabe).
- **Abwärtskompatibilität:** Bestehende Regeln in `data/schedules.json` und Workflows in `data/automations.json` funktionieren unverändert weiter (optionaler 1-Klick-Import bestehender `schedules.json`-Regeln in den TV-Programm-Planer).

## Akzeptanzkriterien

- [ ] TV-Programm-Slots mit Start-/Endzeit, Wochentagen, Quelle, IF-Conditions/Fallback-Kette und Pausenüberbrückern (Videos, Musikbett/Soundboard, Szene/Screen) lassen sich über API und GUI erstellen, bearbeiten und visuell in einer Tages-/Wochen-Timeline darstellen.
- [ ] Bei Lücken im Sendeplan oder Offline-Ausfällen greifen automatisch die konfigurierten Video-/Musik-Pausenüberbrücker und beenden sich sauber ohne RTMP-Abbruch, sobald das reguläre Programm übernimmt.
- [ ] `AutomationEngine` unterstützt erweiterte `flow_condition`-Prüfungen (`streamer_online`, `time_range`, `pause_duration_seconds`, `AND`/`OR`), Soundboard-Actions (`action_soundboard_play`/`stop`), `action_play_filler` und `trigger_program_slot` inklusive UI-Inspektor und Presets.
- [ ] Overlay-Variablen (`{{program_current}}`, `{{program_next}}`, `{{program_next_time}}`) und Cockpit-Anzeige spiegeln den aktiven Programmstatus in Echtzeit per SSE wider.
- [ ] Unit- und Integrationstests für Slot-Auswertung, IF-Conditions, Filler-Start/-Stopp, Soundboard-Kopplung und API-Endpunkte sowie `npm run check` und `npm run build` sind grün.
