# AUTOLIVE – Automatische Stream- & YouTube-Steuerung

**AUTOLIVE** steuert in RELAY die Überwachung bevorzugter TikTok-Streamer (`preferred: true`), deren automatischen Start/Wechsel im Relay sowie Start und Beenden der zugehörigen YouTube-Broadcasts.

> **Siehe auch:** [Home](Home) · [TV-Programm-Planer](TV-Programm-Planer) · [YouTube Setup (Repo)](https://github.com/positroniumlabs/relay-ts/blob/main/docs/YOUTUBE.md)

---

## Ablauf im Überblick

```mermaid
flowchart TD
    OM["OnlineMonitor (tiktok / external)"] -->|Streamer online| Eval{"AutoLive-Modus"}
    Eval -->|off| Manual["Manuelle Steuerung"]
    Eval -->|assist| Assist["Assist: Metadaten & Status"]
    Eval -->|idle_only| IdleCheck{"RELAY in idle?"}
    Eval -->|takeover| Takeover["Takeover: returnTarget sichern"]
    IdleCheck -->|Ja| StartPref["Start mit allowOfflineWait: false"]
    Takeover --> StartPref
    StartPref --> Sink["YouTubeSink → onStreamStarted()"]
    Sink --> YT["Broadcast anlegen/finden → live"]
    StartPref -->|Abbruch / Offline| Grace["Abbruch-Kulanz (Standard 45 s)"]
    Grace -->|Reconnect ok| StartPref
    Grace -->|2× Offline oder abgelaufen| End["Session beenden"]
    End -->|returnTarget| Return["Rückkehr zum Ursprung"]
    End -->|Weiterer Preferred online| NextPref["Nächsten Preferred starten"]
    End -->|offline_fallback_target| Fallback["Queue / Playlist"]
    End -->|Sonst| Idle["idle + YouTube onStreamStopped()"]
```

---

## Modi (`AUS | IDLE | TAKE | ASSIST`)

Umgeschaltet wird zentral über **AUTOLIVE** im Dashboard-Header, im Cockpit oder unter **YouTube → Auto-Live & Baukasten** (`PUT /api/youtube/automation/mode`):

| Modus | Relay-Verhalten | YouTube-Verhalten |
| --- | --- | --- |
| **`off` (AUS)** | Deaktiviert AutoLive. Ein laufender AutoLive-Stream läuft **manuell weiter** und wird nicht abgebrochen. | Kein automatisches Erstellen/Starten/Stoppen. |
| **`idle_only` (IDLE)** | Startet bevorzugte Streamer nur im Leerlauf (`idle`/`error`, optional über manuellen Screen bei `idle_allow_while_screen`). | Aktiviert `auto_create_broadcast`, schaltet beim Sink-Start `live` und beendet beim Stopp. |
| **`takeover` (TAKE)** | Übernimmt laufende Nicht-Preferred-Streams, Playlists oder die Queue und merkt sich das Ursprungsziel (`returnTarget`). | Wie `idle_only`; nutzt optional `offline_fallback_target` als Lückenfüller. |
| **`assist` (ASSIST)** | Kein Auto-Start/Stop (außer konfigurierter Assist-Fallback nach `assist_fallback_offline_minutes`). | Hält Titel/Beschreibung/Slate aktuell und zeigt bei `testing`/`ready` einen „Jetzt live gehen“-Hinweis. |

---

## Abbruch-Kulanz & sauberes automatisches Ausschalten

RELAY unterscheidet strikt zwischen **manuellen Streams** (`session_origin: 'manual'`) und **AutoLive-Sessions** (`autolive_idle` / `autolive_takeover`):

1. **Keine Offline-Geisterstreams beim Start:** AutoLive startet immer mit `allowOfflineWait: false`. Ist der Streamer beim `resolve()` bereits offline, entsteht kein Pausenscreen und kein YouTube-Livestream.
2. **Abbruch-Kulanz (`online.autolive_disconnect_grace_seconds`, Standard `45` s, Bereich `0–300` s):**
   - Bricht ein AutoLive-Stream ab, versucht RELAY nur innerhalb dieser Kulanzzeit zu reconnecten.
   - Bei `0` s beendet bzw. wechselt RELAY sofort beim ersten Abbruch.
   - Meldet TikTok **zweimal hintereinander** `StreamerOfflineError` (~5–8 s) oder läuft die Kulanz ab, wird `disconnectProtection` zurückgesetzt und:
     - bei `takeover`: Rückkehr zu `returnTarget` (mit `allowOfflineWait: false`),
     - sonst Wechsel auf den nächsten verfügbaren `preferred`-Streamer (auch mit niedrigerer Priorität),
     - sonst `offline_fallback_target` (falls konfiguriert),
     - sonst sauber **`stopInternalLocked()` → `idle`**, inklusive unmittelbarem `YouTubeAuthService.onStreamStopped()`.
   - Manuelle Streams behalten weiterhin das reguläre `pause.max_minutes` / `pause.disconnect_max_minutes`-Verhalten.
3. **Race-Schutz auf YouTube:** `onStreamStopped()` wartet ein noch laufendes `inFlightStarts` für denselben Stream-Key ab, sodass schnelle Start→Stopp-Abläufe keinen Broadcast im Status `live` zurücklassen.

---

## Zeitfenster, Countdown & Sperren

- **Zeitfenster (`auto_start_time_window` + `auto_stop_on_window_end`):** Ein eigener Boundary-Timer beendet bei Fensterschluss **nur** aktive AutoLive-Sessions (nie manuelle Streams oder `assist`) und schließt den YouTube-Broadcast sofort (`immediateCompleteYouTube: true`).
- **Shutdown-Countdown (`disable_autolive`):** Schaltet AutoLive beim Ablauf vollständig ab (inklusive `youtube.auto_create_broadcast: false`), sodass kein `TEILWEISE`-Status entsteht.
- **Manueller Stopp vs. Cooldown:** Wird ein bevorzugter Streamer manuell gestoppt, bleibt er gesperrt, bis er auf TikTok einmal offline war (oder unter **YouTube → Auto-Live & Baukasten** auf **„Cooldown-Sperren aufheben“** geklickt wird).
- **Online-Monitor-Sicherheit:** Steht `online.provider` beim Einschalten von AutoLive noch auf `external` ohne `source_url`, wechselt RELAY automatisch auf `tiktok`.

---

## Konfiguration & API-Kurzreferenz

### Wichtige Felder (`config/settings.yml`)

- `online.preferred_auto_mode`: `off` | `idle_only` | `takeover` | `assist`
- `online.autolive_disconnect_grace_seconds`: `45` (Sekunden, `0–300`)
- `online.preempt_higher_priority`: `true`
- `online.idle_allow_while_screen`: `false`
- `online.offline_fallback_target`: `""` | `"queue"` | `"playlist:<id>"`
- `youtube.auto_create_broadcast`, `youtube.auto_start` (`off` | `always` | `window_only`), `youtube.auto_stop` (`off` | `always` | `idle_only`), `youtube.auto_stop_on_window_end`

### Endpunkte & Telemetrie

- `PUT /api/youtube/automation/mode` – Modus atomar wechseln (`{ mode }`)
- `PUT /api/youtube/automation` – Detail-Timings, Zeitfenster & Metadaten-Verhalten speichern
- `GET /api/youtube/automation/state` – Laufzeitstatus, aktive Delays, Timer & Sperren
- `POST /api/youtube/automation/recheck` – Sofortige Prüfung anstoßen
- `POST /api/youtube/automation/clear-cooldown` – Sperren aufheben
- SSE `status.autolive` – Live-Sync für `AutoLiveControl`, Cockpit-Telemetrie und `autolive_hud`-Overlays
