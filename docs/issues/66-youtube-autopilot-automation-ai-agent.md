## Ziel

Die YouTube- und Workflow-Automation in RELAY zu einem vollautomatischen **AUTOPILOT-Modus** ausbauen, der YouTube-Lives End-to-End **plant, anlegt, vorbereitet, live schaltet, während des Streams managt und sauber beendet** – deterministisch über feste Regeln und optional unterstützt durch einen **KI-Agenten** (z. B. für Titel/Beschreibungen, Zeitplanung, Thumbnail-Auswahl und Störungs-/Regie-Entscheidungen).

## Ist-Zustand & Lücken

- **YouTube-Automation (`src/core/youtube/automation.ts`, `src/core/youtube/service.ts`):**
  - Bisher existieren nur `auto_mode: 'off' | 'relay_only' | 'all'` mit `pickBroadcastToStart` (sucht lediglich *bereits vorhandene* Broadcasts im ±30-Minuten-Fenster `DEFAULT_START_WINDOW_MS`) und `pickBroadcastsToComplete` bei `onStreamStarted` / `onStreamStopped`.
  - Es werden keine geplanten Broadcasts automatisch erstellt (`insertBroadcast` + `bindBroadcast`), keine dynamischen Titel/Beschreibungen/Thumbnails generiert, keine YouTube-Stream-Health-/Transition-Retries überwacht und keine Langlauf-/24-7-Rotationen (YouTube-12h-Limit) gehandhabt.
- **Automations-Engine (`src/core/automations/automation-engine.ts`, `src/core/automations/types.ts`, `AutomationsView.vue`):**
  - Unterstützt zwar `action_youtube_create_broadcast` und `action_youtube_go_live`, es fehlen jedoch YouTube-Trigger (z. B. Broadcast geplant/live/beendet/Health schlecht), Actions für Live-Updates (`title`, `description`, `privacy`, Thumbnail via `setBroadcastThumbnail`) sowie durchgängige Template-Variablen (`{{streamer.name}}`, `{{broadcast.id}}`, `{{broadcast.watch_url}}`).
  - `action_telegram` loggt aktuell nur, statt echte Regie-Meldungen/Freigaben über den Telegram-Bot zu versenden.
- **Agenten- & KI-Integration (`src/core/mcp/tool-registry.ts`, `src/core/mcp/server.ts`):**
  - `AgentToolRegistry` bietet bislang keine YouTube-Broadcast- oder Autopilot-Tools; ein interner, optional zuschaltbarer KI-Regie-Agent (Provider-Konfiguration, Guardrails, Freigabe- vs. Auto-Execute-Modus) fehlt vollständig.

## Geplante Architektur & Bausteine

### 1. Dedizierter `AUTOPILOT`-Modus (`src/core/youtube/autopilot.ts` & `Supervisor`)
- **Betriebsmodi (`off` | `assist` | `autopilot`):**
  - `off`: Bisherige Basis-Automation (`off` / `relay_only` / `all`).
  - `assist`: Autopilot plant Broadcasts, Titel, Thumbnails und nächste Schritte als Vorschläge vor und fragt per 1-Klick-Freigabe (Cockpit-Banner & Telegram) an.
  - `autopilot`: Vollautomatische Planung, Erstellung, Live-Schaltung, Laufzeitpflege und Beendigung ohne manuelle Bestätigung.
- **Automatische Planung & Pre-Flight:**
  - **Vorlauf-Planung (*Lead Time*):** Prüft konfigurierbar vor geplanten Zeiten (Scheduler/Kalender) oder bei `streamer_online` / `queue_start`, ob ein passender `created`/`ready`-Broadcast für den Ziel-Ingest vorliegt; erstellt andernfalls automatisch einen Broadcast über `YouTubeAuthService.createBroadcast` inkl. Bindung (`bindBroadcast`) und Eintrag in `YouTubeBroadcastStore`.
  - **Metadaten- & Thumbnail-Pipeline:** Dynamische Templates (`{streamer}`, `{handle}`, `{title}`, `{date}`, `{time}`, `{part}`) mit Fallback-Kette auf `streaming.title_template` sowie automatischem Thumbnail-Upload (`setBroadcastThumbnail` aus Upload-Vorlage, Streamer-Asset oder aktuellem Frame-Snapshot).
  - **Zuverlässige Go-Live-Sequenz:** Überwacht nach Sink-Start den Ingest-Status (`stream_status === 'active'`, `stream_health`) mit gestaffelten Retries (`created → testing → live`), statt blind nach einem einzigen API-Call abzubrechen.
- **Laufzeit-Management & Session-Rotation:**
  - Konfigurierbare **Broadcast-Strategie**: *Ein durchgehender Show-Broadcast* (Titel/Beschreibung werden beim Streamer-Wechsel live gepatcht) oder *ein neuer Broadcast je Streamer/Slot*.
  - **12h-Limit-Schutz (Marathon-/24-7-Betrieb):** Rechtzeitig vor Ablauf (z. B. nach 11,5 h) Ankündigung in Chat/Overlay, Vorab-Erstellung des Folge-Broadcasts und sauberer Übergang (`complete` → neuer Broadcast `live`) bei laufendem `CompositorEngine`-Betrieb.
  - **Auto-Fallback & Abschluss:** Bei anhaltender Quellen-Offline-Zeit (`pause.max_minutes`) gesteuerter Wechsel auf Backup-Playlist/Discovery oder sauberes Beenden (`complete`) des aktiven Broadcasts.

### 2. Erweiterte Automations-Engine (`src/core/automations/`)
- **Neue YouTube-Trigger:** `trigger_youtube_broadcast` (`upcoming_soon`, `went_live`, `completed`, `stream_health_bad`, `duration_limit_approaching`).
- **Neue/erweiterte Actions:**
  - `action_youtube_update_broadcast` (Titel, Beschreibung, Privacy live aktualisieren).
  - `action_youtube_set_thumbnail` (Asset, Streamer-Thumbnail oder aktueller Program-Frame).
  - `action_youtube_autopilot` (Autopilot-Modus wechseln oder Planungszyklus anstoßen).
  - Echte Telegram-Zustellung in `action_telegram` sowie Kontext-Interpolation (`{{...}}`) in allen Action-Parametern.
- **Workflow-Presets (`src/web/src/components/automations/node-catalog.ts`):** Fertige Vorlagen für *„Auto-YT-Live bei Streamer-Online“*, *„Tägliche Show automatisch planen & starten“* und *„11,5h-Marathon-Rotation“*.

### 3. Optionaler KI-Agent-Support (`src/core/agent/` & MCP-Tools)
- **Deterministisch zuerst, KI optional:** Der Autopilot arbeitet auch komplett ohne KI-Anbindung zuverlässig regelbasiert; der KI-Agent ergänzt kontextbezogene Entscheidungen und Texte.
- **Provider-Abstraktion:** Konfigurierbarer LLM-Client (OpenAI-kompatibel, Gemini, Anthropic oder lokales Ollama) mit gekapseltem API-Key (maskiert in `settings.yml`/API, Budget-/Token- und Timeout-Limits).
- **KI-Fähigkeiten im YT-Autopilot:**
  - **Content- & SEO-Generierung:** Erstellt passende YouTube-Titel, Beschreibungen, Kapitel/Hinweise und Hashtags aus aktuellem TikTok-Stream-Titel, Streamer-Profil und Tageszeit (inkl. Wort-/Brand-Safety-Filter).
  - **Smarte Programmplanung:** Empfiehlt oder plant Startzeiten, Backup-Streamer (via Discovery) und Thumbnail-Varianten anhand historischer Online-/Viewer-/Earnings-Daten.
  - **Laufzeit-Copilot:** Erkennt Störungen (Sink-Health, wiederholte Reconnects, fehlendes Signal) oder Chat-Signale und schlägt konkrete Maßnahmen vor (oder führt sie im `autopilot`-Modus innerhalb freigegebener Scopes aus).
- **Erweiterte MCP-Tools (`src/core/mcp/tool-registry.ts`):**
  - `relay_youtube_list_broadcasts`, `relay_youtube_create_broadcast`, `relay_youtube_update_broadcast`, `relay_youtube_transition_broadcast`, `relay_youtube_set_thumbnail`
  - `relay_autopilot_status`, `relay_autopilot_configure`

### 4. API & Dashboard-UI (`YouTubeView.vue`, `AutomationsView.vue`, `DashboardView.vue`)
- **API (`/api/youtube/autopilot` bzw. `/api/autopilot`):**
  - Status-Endpunkt (Modus, aktueller/geplanter Broadcast, nächste Autopilot-Aktion inkl. Countdown, ausstehende `assist`-Freigaben, KI-Status).
  - Endpunkte für Konfiguration, Moduswechsel, `assist`-Freigabe/Ablehnung, Dry-Run („Was würde Autopilot jetzt tun?“) und Entscheidungs-Log.
- **Dashboard & YouTube-Tab:**
  - Prominenter **AUTOPILOT**-Umschalter (`OFF` / `ASSIST` / `AUTOPILOT`) samt Status-Pille im Cockpit und in `YouTubeView.vue`.
  - Lifecycle-Timeline (*Geplant → Gebunden → Pre-Flight → Live → Rotation/Ende*) + Freigabe-Karte im `assist`-Modus.
  - Konfigurationspanel für Regeln (Lead-Time, Templates, Thumbnail-Quelle, Privacy, 11,5h-Rotation, Fallback) sowie optionalen **KI-Agent** (Provider/Modell, System-Prompt/Leitlinien, erlaubte Aktionen).
  - Nachvollziehbares **Autopilot-Entscheidungsprotokoll** (Regel-Treffer vs. KI-Begründung).

## Leitplanken

- **Ausfallsicherheit ohne KI:** Schlägt der KI-Provider fehl, greift ein Timeout oder fehlt ein API-Key, fällt der Autopilot sofort und ohne Stream-Unterbrechung auf deterministische Templates und Regeln zurück.
- **YouTube-Quota- & Idempotenz-Schutz:** Caching von `listBroadcasts` / `listLiveStreams`, Idempotenz-Locks gegen doppelte Broadcast-Erstellung pro Zeitfenster/Ingest sowie klare Warnungen bei Quota-/Auth-Fehlern.
- **Schutz manueller Studio-Broadcasts:** Bestehende, außerhalb von RELAY erstellte YouTube-Broadcasts (`!relay_managed`) bleiben geschützt, solange kein expliziter Override aktiv ist.
- **Sicherheit & Audit:** Keine Secrets (OAuth-Tokens, Stream-Keys, LLM-API-Keys) in Prompts, Logs oder API-Responses; jede Autopilot- und Agenten-Aktion wird mit `source: 'autopilot' | 'agent'` im `AuditLogStore` protokolliert.

## Akzeptanzkriterien

- [ ] Der `AUTOPILOT`-Modus (`off` / `assist` / `autopilot`) ist im Backend (`YouTubeAuthService` / `AutopilotCoordinator`) und im Dashboard (`YouTubeView.vue` + Cockpit-Anzeige) vollständig steuerbar.
- [ ] Im `autopilot`-Modus werden YouTube-Broadcasts automatisch im konfigurierten Vorlauf angelegt, an den aktiven Ingest gebunden, mit dynamischem Titel/Beschreibung/Thumbnail versehen, beim Streamstart zuverlässig auf `live` geschaltet, zur Laufzeit gepflegt (inkl. Rotation vor dem 12h-Limit) und bei Stopp sauber auf `complete` gesetzt.
- [ ] Im `assist`-Modus werden geplante Aktionen und Metadaten-Vorschläge vor Ausführung zur 1-Klick-Freigabe im Dashboard (und optional Telegram) vorgelegt.
- [ ] `AutomationEngine` unterstützt YouTube-Broadcast-Trigger, Broadcast-Update-/Thumbnail-Actions, Kontext-Variablen und echte Telegram-Benachrichtigungen.
- [ ] Ein optional aktivierbarer KI-Agent unterstützt Titel-/Beschreibungs-Generierung, Planungs-Vorschläge und Laufzeit-Management über konfigurierbare LLM-Provider und fällt bei Fehlern deterministisch zurück; zugehörige YouTube- und Autopilot-MCP-Tools sind in `AgentToolRegistry` verfügbar.
- [ ] Idempotenz-Locks, Quota-Schutz, Secret-Maskierung und vollständiges Audit-Logging (`source: 'autopilot' | 'agent'`) sind implementiert.
- [ ] Unit- und Integrationstests für Autopilot-Zustandsübergänge, Broadcast-Planung/-Rotation, KI-Fallback und API-Endpunkte sowie `npm run check` und `npm run build` sind grün.
