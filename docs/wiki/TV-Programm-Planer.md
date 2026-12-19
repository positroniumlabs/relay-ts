# TV-Programm-Planer

Der **TV-Programm-Planer** (eingeführt in **v0.74.0**, Issue #114) ermöglicht eine vollständige 24/7-Wochenplanung mit visueller Timeline, Konflikt-/Lückenprüfung, Fallback-Ketten, Pausenüberbrückern (Fillern) und opt-in automatischer Sendesteuerung.

> **Siehe auch:** [Home](Home) · [AUTOLIVE](AutoLive) · [API, Automationen & Webhooks](API-und-Automationen)

---

## Überblick

Im Dashboard zu finden unter **Programm & Automation → TV-Programm** (`/#/schedules?view=plan`).

- **Persistenz:** `data/program-plan.json` (atomar, Modus `0600`).
- **Wochen-Timeline (Mo–So, 00:00–24:00):** Farbcodierte Slot-Blöcke inkl. automatischem Mitternachts-Split auf den Folgetag.
- **Konflikt- & Lückenprüfung:** Überlappende aktive Slots werden als Konflikte hervorgehoben; unbesetzte Zeitfenster werden automatisch als Lücken ausgewiesen.
- **Opt-in-Automatik:** `auto_enabled` ist standardmäßig `false`, sodass bestehende Instanzen beim Upgrade nicht unerwartet umschalten.

---

## Prioritätskette (`ProgramController`)

Bei aktiviertem `auto_enabled` prüft der `ProgramController` alle **15 Sekunden** (ohne überlappende Ticks) in strikter Reihenfolge:

```mermaid
flowchart TD
    Tick["Tick (alle 15 s)"] --> En{"auto_enabled?"}
    En -->|Nein| Off["disabled (keine Aktion)"]
    En -->|Ja| Hold{"Manueller Screen oder HOLD?"}
    Hold -->|Ja| Manual["manual_hold (nie übersteuern)"]
    Hold -->|Nein| Slot{"Aktiver Programm-Slot?"}
    Slot -->|Ja| Target{"Primärziel / Fallback verfügbar?"}
    Target -->|Ja| Play["Starten oder halten (inkl. Auto-Return)"]
    Target -->|Nein| Wait["wait_seconds_before_filler abwarten"]
    Wait --> Filler["Filler-Video / Fallback-Screen"]
    Slot -->|Nein| GapFiller{"Filler in Lücken aktiv?"}
    GapFiller -->|Ja| Filler
    GapFiller -->|Nein| Idle["idle (Auto-Live bleibt zuständig)"]
```

| Priorität | Modus | Verhalten |
| --- | --- | --- |
| **0** | `disabled` | Automatik ausgeschaltet – rein manuelle/bisherige Steuerung. |
| **1** | `manual_hold` | Ein manueller Pause-/Startscreen oder HOLD wird **niemals** überschrieben. |
| **2** | `slot` | Aktiver Programm-Slot wird gestartet bzw. gehalten (inkl. optionaler `scene_id`). |
| **3** | `fallback` | Ist der primäre Streamer offline, wird die `fallback_targets`-Kette in Reihenfolge geprüft (Streamer, `file:...`, `screen:...`). |
| **4** | `filler` | Nach `wait_seconds_before_filler` starten rotierende/einzelne/zufällige Filler-Videos oder der konfigurierte Fallback-Screen. Ein laufender Clip wird **nie** vorzeitig übersprungen. |
| **5** | `idle` | In unbesetzten Lücken ohne Filler überlässt der Planer die Kontrolle der bestehenden [AUTOLIVE](AutoLive)-Logik. |

### Auto-Return

Sobald während eines Fallbacks oder Fillers ein **höher priorisiertes Ziel** (z. B. der primäre Streamer des aktiven Slots) wieder online geht, schaltet der `ProgramController` automatisch zurück.

---

## Slots & Quelltypen

Unterstützte `source_type`-Werte:

- `streamer` – TikTok-Streamer nach ID (prüft Online-Status und Fallback-Kette)
- `streamer_group` – Streamer-Gruppe
- `playlist` – Playlist-ID
- `queue` – Regie-Queue (`__regie__`)
- `file` – Lokales Video (`file:<dateiname>` aus `data/media/`)
- `screen` – `pause` oder `startup`

Mitternachtsübergreifende Slots (z. B. `22:00` bis `02:00`) werden für Konfliktprüfung, Timeline und Laufzeit-Auswertung automatisch über den Tageswechsel gesplittet.

---

## EPG-Variablen & IF-Conditions

`ProgramEngine.epgVariables()` arbeitet seiteneffektfrei (dreht den Filler-Rotationszähler bei reinen Leseabfragen **nicht** weiter) und stellt folgende Werte bereit:

- `program_current` – Name des aktiven Slots
- `program_next` – Name des nächsten Slots
- `program_next_time` – Startzeit (`HH:MM`) des nächsten Slots
- `program_filler_active` – `'true'` oder `'false'`

In **Automation-Flows** (`flow_condition`) stehen zusätzlich `program_mode`, `streamer_online` und mitternachtsübergreifende `time_range`-Prüfungen bereit (siehe [API, Automationen & Webhooks](API-und-Automationen)).

---

## REST-API

| Methode | Pfad | Beschreibung |
| --- | --- | --- |
| `GET` | `/api/program` | Liefert `plan`, `state`, `controller`, `conflicts`, `gaps` und `epg` |
| `POST` | `/api/program/slots` | Neuen Slot anlegen (`201`) |
| `PUT` | `/api/program/slots/:id` | Slot aktualisieren |
| `DELETE` | `/api/program/slots/:id` | Slot löschen (`204`) |
| `PUT` | `/api/program/filler` | Filler-Konfiguration aktualisieren |
| `PUT` | `/api/program/automation` | `{ auto_enabled: boolean }` umschalten und sofort `tick()` ausführen |
