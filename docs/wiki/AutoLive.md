# AUTOLIVE – Automatische Stream- & YouTube-Steuerung

**AUTOLIVE** steuert in RELAY die vollautomatische Überwachung bevorzugter TikTok-Streamer, deren Start/Übernahme im Relay sowie den vollständigen Lebenszyklus der zugehörigen YouTube-Broadcasts – inklusive sauberem automatischem Beenden bei Stream-Ende, Verbindungsabbruch oder Zeitfenster-Schluss.

Das **AUTOLIVE-Thumbnail** zeigt das RELAY-Zeichen, den Streamernamen und
bei abweichendem Namen den TikTok-Handle. Die rechten Ecken und der untere
Rand bleiben für YouTube frei. Titel und Beschreibung lassen sich im
Baukasten unabhängig vom Vorschaubild bearbeiten.

---

## Überblick

```mermaid
flowchart TD
    OM["OnlineMonitor<br/>(tiktok / external)"] -->|Streamer online| Eval{"AutoLive-Modus"}
    Eval -->|off| Manual["Nur manuelle Steuerung"]
    Eval -->|assist| Assist["Assist: Metadaten & Status<br/>(kein Auto-Start/Stop)"]
    Eval -->|idle_only| IdleCheck{"RELAY in idle?<br/>(oder Screen bei Override)"}
    Eval -->|takeover| Takeover["Takeover: returnTarget sichern<br/>und bevorzugten Streamer starten"]
    IdleCheck -->|Ja| StartPref["Start mit allowOfflineWait: false<br/>(sessionOrigin = autolive_*)"]
    Takeover --> StartPref
    StartPref --> Sink["YouTubeSink startet →<br/>onStreamStarted()"]
    Sink --> YT["Broadcast anlegen/finden<br/>→ testing → live"]
    StartPref -->|Abbrüche / Offline| Grace["Abbruch-Kulanz<br/>(autolive_disconnect_grace_seconds)"]
    Grace -->|Reconnect ok| StartPref
    Grace -->|2× Offline oder Kulanz abgelaufen| End["handleAutoLiveSessionEndedLocked"]
    End -->|returnTarget vorhanden| Return["Rückkehr zum vorherigen Ziel"]
    End -->|Anderer Preferred online| NextPref["Nächsten Preferred starten"]
    End -->|offline_fallback_target gesetzt| Fallback["Queue / Playlist starten"]
    End -->|Sonst| Idle["stopInternalLocked() → idle<br/>→ YouTube onStreamStopped()"]
```

---

## Zeitstempel in der YouTube-Beschreibung

Unter **YouTube → Auto-Live & Baukasten → Beschreibungs-Baukasten** auf
**+ Zeitstempel** klicken, den Block mit den Pfeilen positionieren und den
Baukasten speichern. Die Vorschau zeigt Beispieldaten. Für die laufende
Aktualisierung müssen die automatischen Metadaten-Updates aktiviert sein.

```text
Zeitstempel
00:00 Alice (@alice)
08:42 Bob (@bob)
09:05 Alice (@alice)
1:03:17 Carol (@carol)
```

RELAY erfasst manuelle und automatische Streamerwechsel der Hauptquelle,
sobald der Sink das erste Bild nach dem eingestellten Delay angenommen hat.
Die Zeiten beziehen sich auf den tatsächlichen YouTube-Sendebeginn. Bei
Vorspann oder spätem Einstieg steht zuerst `00:00 Streamstart`. Ein Reconnect
zum selben Streamer erzeugt keinen weiteren Eintrag.

Der Verlauf bleibt pro Broadcast-ID über Neustarts erhalten. RELAY bündelt
schnelle Wechsel bis zum nächsten Abgleich (standardmäßig 120 Sekunden) und
versucht beim Stoppen, offene Einträge zu veröffentlichen. Das Tagesbudget
gilt weiterhin. Ist die Beschreibung voll, erscheinen nur so viele vollständige
Zeilen, wie neben den anderen Blöcken Platz haben. Die Liste funktioniert auch
bei kurzen Wechseln, für die YouTube keine Videokapitel anzeigt.

## Modi im Detail

Die Auswahl erfolgt einheitlich über **AUTOLIVE (`AUS | IDLE | TAKE | ASSIST`)** im Dashboard-Header, im Cockpit oder unter **YouTube → Auto-Live & Baukasten** (`PUT /api/youtube/automation/mode`). Alle Ansichten teilen sich denselben atomaren Backend-Zustand.

| Modus | Beschreibung | Relay-Start / Übernahme | YouTube Broadcast |
| --- | --- | --- | --- |
| **`off` (AUS)** | Automatik deaktiviert | Kein automatischer Start | Kein automatisches Anlegen/Steuern; laufender AutoLive-Stream läuft manuell weiter |
| **`idle_only` (IDLE)** | Standby-Automatik | Startet bevorzugten Streamer (`preferred: true`) nur bei `idle`/`error` (optional über manuellen Screen via `idle_allow_while_screen`) | Legt bei Bedarf Broadcast an (`auto_create_broadcast: true`) und schaltet `live` / `complete` |
| **`takeover` (TAKE)** | Aktive Übernahme | Unterbricht laufenden Nicht-Preferred-Stream oder Playlist/Queue, merkt sich `returnTarget` und kehrt nach Ende zurück | Wie `idle_only`; nutzt ggf. `offline_fallback_target` als Lückenfüller |
| **`assist` (ASSIST)** | Begleitmodus | Kein Auto-Start/Stop im Relay (außer konfigurierter Assist-Fallback greift) | Synchronisiert Titel, Beschreibung & Slate-Thumbnail und warnt im Cockpit bei `testing`/`ready`-Broadcasts |

### Priorität & Verdrängung (`preempt_higher_priority`)

- Bevorzugte Streamer werden über `priority` sortiert (**kleinere Zahl = höhere Priorität**, z. B. `1` vor `5`).
- Solange ein **AutoLive-gestarteter** Streamer läuft und `preempt_higher_priority: true` aktiv ist, übernimmt ein anderer `preferred`-Streamer nur dann vorzeitig, wenn seine Prioritätszahl **strikt kleiner** ist.
- **Manuell gestartete** bevorzugte Streamer werden nicht durch `preempt_higher_priority` verdrängt.

### Assist-Modus & Assist-Fallback

- Im Modus `assist` greift RELAY nicht in Start/Stop ein, hält aber Titel/Beschreibung (und optional Thumbnail) aktuell und blendet im Dashboard einen **„Jetzt live gehen“**-Hinweis (`assist_hint`) ein, falls ein gebundener Broadcast noch in `ready` oder `testing` steht.
- Über `assist_fallback_mode` (`off` | `idle_only` | `takeover`) und `assist_fallback_offline_minutes` (Default `0`) kann optional ein Fallback greifen, sobald der primäre bevorzugte Streamer die konfigurierte Minutenzahl offline ist.

---

## Trennung: AutoLive-Session vs. Manueller Stream

Ein zentrales Designprinzip ist die explizite Unterscheidung zwischen **manuellen Streams** (`session_origin: 'manual'`) und **AutoLive-Sessions** (`autolive_idle` / `autolive_takeover`):

### 1. Start ohne „Geister-Broadcasts“ (`allowOfflineWait: false`)
- Startet AutoLive einen Streamer, wird `allowOfflineWait: false` übergeben.
- Schlägt das Auflösen der TikTok-Quelle bereits beim Start mit `StreamerOfflineError` fehl (z. B. veralteter Monitor-Cache), startet RELAY **keinen** Pausenscreen und **keinen** YouTube-Broadcast, sondern setzt einen 120-s-Cooldown und prüft den nächsten verfügbaren Kandidaten bzw. bleibt `idle`.

### 2. Verbindungsabbrüche & automatisches Ausschalten (`autolive_disconnect_grace_seconds`)
- **Manueller Stream (`manual`):** Bei Abbruch greift weiterhin der klassische Disconnect-Schutz mit Pausenscreen und `pause.disconnect_max_minutes` (Default `5` Min.) bzw. `pause.max_minutes` (Default `15` Min.).
- **AutoLive-Session (`autolive_idle` / `autolive_takeover`):**
  - Reißt die Quelle ab oder stallt, läuft ein eigenes, kurzes Kulanzfenster (`online.autolive_disconnect_grace_seconds`, Default **`45` s**, einstellbar **`0–300` s**).
  - Bei `0` s wechselt RELAY sofort beim ersten Abbruch/Stall weiter bzw. in `idle`.
  - Bei `> 0` s laufen schnelle Reconnect-Versuche (alle 3–4 s). Liefert TikTok zweimal in Folge eindeutig `StreamerOfflineError` (~5–8 s) **oder** läuft die Abbruch-Kulanz ab, beendet `handleAutoLiveSessionEndedLocked` die Session sofort:
    1. `disconnectProtection` wird zurückgesetzt und der beendete Streamer erhält einen 120-s-Cooldown.
    2. In `takeover` mit `returnTarget`: Rückkehr zum ursprünglichen Ziel (Streamer mit `allowOfflineWait: false`, oder lokale Playlist/Video).
    3. Sonst: Sofortiger Wechsel zu einem anderen online befindlichen `preferred`-Streamer (**unabhängig** von dessen Prioritätszahl).
    4. Sonst (im `takeover`/Fallback-Modus): Start des `offline_fallback_target` (`queue` oder `playlist:<id>`).
    5. Sonst: **Sauberes Beenden über `stopInternalLocked()` → Zustand `idle`**, Sink stoppt, und `YouTubeAuthService.onStreamStopped()` beendet den Broadcast ohne 15-Min.-Pausenverzögerung.

### 3. Verhalten bei `AUTOLIVE → AUS`
- Wird AutoLive während eines laufenden AutoLive-Streams auf `AUS` gestellt, wird **nur die Automatik deaktiviert** (`deactivateAutoLive()`):
  - Offene AutoLive-Timer (Recheck, Start-Delay, Abbruch-Kulanz) und `returnTarget` werden gelöscht.
  - Die laufende Session wird auf `manual` herabgestuft und läuft weiter, bis sie manuell gestoppt wird (oder das reguläre `pause.max_minutes`-Limit greift).

---

## YouTube-Automatik, Zeitfenster & Shutdown-Countdown

### Start & Stop auf YouTube
- **Start (`onStreamStarted`):** Sobald der Sink ~5 s stabil sendet, sucht RELAY einen passenden geplanten Broadcast (`± auto_start_window_minutes`, Standard 30 Min.) oder legt bei `auto_create_broadcast: true` automatisch einen neuen Broadcast per Baukasten + Slate-Thumbnail an und schaltet auf `live` (mit konfigurierbaren Retries).
- **Stop (`onStreamStopped`):**
  - Wartet zunächst auf ein noch laufendes `inFlightStarts` für denselben Stream-Key, damit schnelle Start→Stopp-Wechsel keinen verwaisten `live`-Broadcast hinterlassen.
  - Steuert über `youtube.auto_stop`:
    - `always`: Beendet den Broadcast nach `auto_stop_delay_seconds` (Default `0` s).
    - `idle_only`: Wartet nach Sink-Stopp noch `auto_stop_idle_minutes` (Default `15` Min.) als Leerlauf-Schutz – wird ein neuer Stream gestartet, wird der geplante Stopp abgebrochen.
    - `off`: Kein automatisches `complete`.

### Zeitfenster (`auto_start_time_window` & `auto_stop_on_window_end`)
- Ist `auto_start_mode: 'window_only'` (oder `auto_start_time_window.enabled: true`) aktiv, starten AutoLive und YouTube-Transitions nur innerhalb der konfigurierten Wochentage/Uhrzeiten (inkl. Über-Nacht-Fenster wie `22:00–02:00` in der gewählten IANA-Zeitzone).
- Ein dedizierter Boundary-Timer (`windowBoundaryTimer`) überwacht das Fensterende unabhängig vom `OnlineMonitor`-Intervall und übersteht auch Server-Neustarts.
- Bei `auto_stop_on_window_end: true` beendet RELAY bei Fensterschluss **ausschließlich aktive AutoLive-Sessions** (`autolive_idle` / `autolive_takeover`, nie `assist` oder manuelle Streams) und setzt den YouTube-Broadcast sofort (`immediateCompleteYouTube: true`) auf `complete`.

### Shutdown-Countdown (`disable_autolive`)
- Läuft der Abschalt-Countdown (`data/countdown.json`) mit `disable_autolive: true` ab, wendet RELAY denselben atomaren `off`-Patch (`buildAutoLiveSettingsPatch`) an – dadurch werden `preferred_auto_mode`, `auto_switch_preferred` **und** `youtube.auto_create_broadcast` sauber deaktiviert (kein `TEILWEISE`-Status).

---

## Sperren, Cooldowns & Online-Monitor

### Manueller Stopp vs. Auto-Cooldown
- **Manueller Stopp (`POST /api/stream/stop`):** Markiert einen laufenden `preferred`-Streamer als manuell gestoppt (`manualStoppedIds`). Er startet **nicht** nach 5 Minuten wieder neu, solange er durchgehend live ist – erst nach einem echten Offline-Wechsel (`OnlineMonitor` meldet `offline`) oder über **„Cooldown-Sperren aufheben“** (`POST /api/youtube/automation/clear-cooldown`).
- **AutoLive-Ende / Fehlstart:** Setzt einen zeitlich begrenzten Cooldown (120 s bzw. 300 s bei Takeover-Rückkehr), der bei Offline-Erkennung ebenfalls sofort bereinigt wird.

### Online-Monitor (`settings.online`)
- Beim Aktivieren von AutoLive wird `online.enabled = true` gesetzt. Steht `online.provider` noch auf `'external'` ohne eingetragene `source_url`, schaltet RELAY automatisch auf `provider: 'tiktok'` um (mit Toast-Hinweis).
- Über `StatusSnapshot.autolive` (`monitor_usable`, `monitor_provider`, `monitor_last_poll_at`) erkennt das Dashboard sofort, falls der Monitor trotz aktivem AutoLive nicht arbeitsfähig ist.

---

## Konfiguration (`config/settings.yml`)

```yaml
online:
  enabled: true
  provider: tiktok                  # tiktok | external
  account_id: ""                    # Optionales TikTok-Account-ID für Checks
  source_url: ""                    # Nur bei provider: external
  interval: 60                      # Prüfintervall in Sekunden (10–3600)
  preferred_auto_mode: idle_only    # off | idle_only | takeover | assist
  preempt_higher_priority: true     # Kleinere priority-Zahl darf aktiven AutoLive verdrängen
  autolive_disconnect_grace_seconds: 45  # Kulanz bei Abbruch im AutoLive (0–300 s)
  idle_allow_while_screen: false    # idle_only darf auch über manuellen Screen starten
  assist_fallback_mode: off         # off | idle_only | takeover
  assist_fallback_offline_minutes: 0
  offline_fallback_target: ""       # "" | "queue" | "playlist:<id>"

youtube:
  auto_transition: true
  auto_mode: relay_only             # off | relay_only | all
  auto_create_broadcast: true
  auto_start: always                # off | always | window_only (oder boolean)
  auto_stop: always                 # off | always | idle_only (oder boolean)
  auto_start_window_minutes: 30
  auto_start_delay_seconds: 0       # Flapping-Schutz nach Online-Erkennung
  auto_stop_delay_seconds: 0        # Cooldown vor YouTube complete
  auto_stop_idle_minutes: 15        # Wartezeit bei auto_stop: idle_only
  auto_stop_on_window_end: false
  auto_start_time_window:
    enabled: false
    days: [0, 1, 2, 3, 4, 5, 6]
    start_time: "18:00"
    end_time: "23:00"
    timezone: Europe/Berlin
```

---

## API & Echtzeit-Telemetrie (SSE)

### Wichtige Endpunkte

| Methode | Pfad | Beschreibung |
| --- | --- | --- |
| `PUT` | `/api/youtube/automation/mode` | Setzt den AutoLive-Modus (`off`, `idle_only`, `takeover`, `assist`) atomar für `online` + `youtube` |
| `PUT` | `/api/youtube/automation` | Konfiguriert Timing, Zeitfenster, Metadaten-Verhalten und Auto-Create/Start/Stop |
| `GET` | `/api/youtube/automation/state` | Laufzeitstatus (`effective_mode`, `pending_start_delays`, `pending_stop_timers`, `suppressed_streamers`, `assist_hint`, `history`) |
| `POST` | `/api/youtube/automation/recheck` | Stößt sofort eine AutoLive-Prüfung & ggf. Übernahme an |
| `POST` | `/api/youtube/automation/clear-cooldown` | Hebt Cooldown-/manuelle Sperren auf (optional `{ streamer_id }`) |
| `POST` | `/api/youtube/automation/sync-metadata` | Pusht Titel/Beschreibung/Slate sofort an den laufenden Broadcast |

### SSE `status.autolive`

Jeder `status`-Snapshot (`/api/events` und `GET /api/status`) enthält im Feld `autolive` den synchronen Live-Zustand für Dashboard & Overlays (`autolive_hud`, `{{auto_live}}`, `{{auto_live_mode}}`, `{{auto_live_timer}}`):

- `configured_mode`, `effective_mode`, `active`, `partial`
- `session_origin` (`"manual"` | `"autolive_idle"` | `"autolive_takeover"` | `null`)
- `disconnect_grace_remaining_seconds` (laufender Countdown bis `idle`/Wechsel nach Abbruch)
- `monitor_usable`, `monitor_provider`, `monitor_last_poll_at`

---

## Fehlerbehebung

- **Stream geht nach Abbruch nicht in `idle`:** Prüfen, ob der Stream manuell gestartet wurde (`session_origin: "manual"` → nutzt `pause.max_minutes`) oder ob `autolive_disconnect_grace_seconds` hoch eingestellt ist.
- **AutoLive startet manuell gestoppten Streamer nicht mehr:** Gewollt, solange der Streamer auf TikTok durchgehend online bleibt. Im Tab **YouTube → Auto-Live & Baukasten** auf **„Cooldown-Sperren aufheben“** klicken oder warten, bis der Streamer einmal offline war.
- **Status steht auf `TEILWEISE` (orange LED):** `online.enabled` ist aktiv, aber `preferred_auto_mode` und `youtube.auto_create_broadcast` passen nicht zusammen (z. B. `auto_create_broadcast` manuell ausgeschaltet). Ein Klick auf den gewünschten Modus in `AutoLiveControl` gleicht beides wieder ab.
- **Grüne LED, aber nichts startet:** `status.autolive.monitor_usable` prüfen (z. B. `external` mit ungültiger URL oder fehlende Cookies beim `tiktok`-Provider) sowie ob bei den gewünschten Streamern `preferred: true`, `enabled: true` und ein YouTube-Key hinterlegt sind.
